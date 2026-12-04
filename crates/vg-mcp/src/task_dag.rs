//! Transactional Agent Task DAG Manager (ported & upgraded from legacy VibeGraph Java v1 `TaskDagManager.java`).
//!
//! Supports acyclic dependency registration, retry replacement re-pointing (`Superseded`),
//! downstream escalation blocking (`BlockedEscalated` / `BlockedUpstreamEscalation`),
//! manual rescue recovery, and merge gating.

use anyhow::{anyhow, bail, Result};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::RwLock;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TaskStatus {
    Pending,
    InProgress,
    BlockedOnMerge,
    Completed,
    Superseded,
    BlockedEscalated,
    BlockedUpstreamEscalation,
}

impl TaskStatus {
    pub fn is_active(self) -> bool {
        matches!(
            self,
            TaskStatus::Pending | TaskStatus::InProgress | TaskStatus::BlockedOnMerge
        )
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentTask {
    pub id: String,
    pub title: String,
    pub owner_agent: String,
    pub status: TaskStatus,
    pub retry_count: u32,
    pub max_retries: u32,
    pub depends_on: Vec<String>,
    pub dependents: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replacement_task_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure_reason: Option<String>,
    pub updated_at: String,
}

impl AgentTask {
    pub fn new(id: impl Into<String>, title: impl Into<String>, owner_agent: impl Into<String>, max_retries: u32) -> Self {
        Self {
            id: id.into(),
            title: title.into(),
            owner_agent: owner_agent.into(),
            status: TaskStatus::Pending,
            retry_count: 0,
            max_retries,
            depends_on: Vec::new(),
            dependents: Vec::new(),
            replacement_task_id: None,
            failure_reason: None,
            updated_at: Utc::now().to_rfc3339(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskDagEvent {
    pub event_type: String,
    pub task_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replacement_task_id: Option<String>,
    pub details: String,
    pub timestamp: String,
}

#[derive(Debug, Default)]
struct DagInner {
    tasks: BTreeMap<String, AgentTask>,
    events: Vec<TaskDagEvent>,
}

/// Thread-safe Agent Task DAG state machine enforcing cycle freedom and atomic failure/retry propagation.
#[derive(Debug, Default)]
pub struct TaskDagManager {
    inner: RwLock<DagInner>,
}

impl TaskDagManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register_task(
        &self,
        id: &str,
        title: Option<&str>,
        owner_agent: Option<&str>,
        max_retries: u32,
    ) -> Result<AgentTask> {
        let clean_id = id.trim();
        if clean_id.is_empty() {
            bail!("task_id is required");
        }
        let mut guard = self.inner.write().unwrap();
        if let Some(existing) = guard.tasks.get(clean_id) {
            return Ok(existing.clone());
        }
        let task = AgentTask::new(
            clean_id,
            title.filter(|s| !s.trim().is_empty()).unwrap_or(clean_id),
            owner_agent.filter(|s| !s.trim().is_empty()).unwrap_or("agent"),
            max_retries,
        );
        guard.tasks.insert(clean_id.to_string(), task.clone());
        guard.events.push(TaskDagEvent {
            event_type: "task_registered".to_string(),
            task_id: clean_id.to_string(),
            replacement_task_id: None,
            details: format!("Registered task '{}' (max_retries={})", task.title, max_retries),
            timestamp: Utc::now().to_rfc3339(),
        });
        Ok(task)
    }

    pub fn get_task(&self, task_id: &str) -> Option<AgentTask> {
        let guard = self.inner.read().unwrap();
        guard.tasks.get(task_id.trim()).cloned()
    }

    pub fn snapshot(&self) -> (Vec<AgentTask>, Vec<TaskDagEvent>) {
        let guard = self.inner.read().unwrap();
        let tasks: Vec<AgentTask> = guard.tasks.values().cloned().collect();
        let events: Vec<TaskDagEvent> = guard.events.iter().rev().take(50).cloned().collect();
        (tasks, events)
    }

    pub fn set_active_status(&self, task_id: &str, next_status: TaskStatus) -> Result<AgentTask> {
        let tid = task_id.trim();
        if tid.is_empty() {
            bail!("task_id is required");
        }
        if !next_status.is_active() {
            bail!(
                "set_active_status only transitions to active statuses (Pending, InProgress, BlockedOnMerge); use complete/fail/rescue for {:?}",
                next_status
            );
        }
        let mut guard = self.inner.write().unwrap();
        let updated = {
            let task = guard
                .tasks
                .get_mut(tid)
                .ok_or_else(|| anyhow!("task not found: {}", tid))?;
            if !task.status.is_active() {
                bail!("cannot update status of task '{}' in terminal/blocked status {:?}", tid, task.status);
            }
            task.status = next_status;
            task.updated_at = Utc::now().to_rfc3339();
            task.clone()
        };
        guard.events.push(TaskDagEvent {
            event_type: "task_status_changed".to_string(),
            task_id: tid.to_string(),
            replacement_task_id: None,
            details: format!("Task '{}' -> {:?}", tid, next_status),
            timestamp: Utc::now().to_rfc3339(),
        });
        Ok(updated)
    }

    pub fn link_dependency(&self, upstream_id: &str, downstream_id: &str) -> Result<()> {
        let up = upstream_id.trim();
        let down = downstream_id.trim();
        if up.is_empty() || down.is_empty() {
            bail!("both upstream_task_id and downstream_task_id are required");
        }
        if up == down {
            bail!("a task cannot depend on itself");
        }
        let mut guard = self.inner.write().unwrap();
        if !guard.tasks.contains_key(up) {
            bail!("upstream task not found: {}", up);
        }
        if !guard.tasks.contains_key(down) {
            bail!("downstream task not found: {}", down);
        }
        if is_reachable(&guard.tasks, down, up) {
            bail!("adding dependency '{}' -> '{}' would create a cycle", up, down);
        }

        if let Some(u) = guard.tasks.get_mut(up) {
            if !u.dependents.contains(&down.to_string()) {
                u.dependents.push(down.to_string());
                u.updated_at = Utc::now().to_rfc3339();
            }
        }
        if let Some(d) = guard.tasks.get_mut(down) {
            if !d.depends_on.contains(&up.to_string()) {
                d.depends_on.push(up.to_string());
                d.updated_at = Utc::now().to_rfc3339();
            }
        }
        Ok(())
    }

    pub fn handle_task_success(&self, task_id: &str) -> Result<AgentTask> {
        let tid = task_id.trim();
        let mut guard = self.inner.write().unwrap();
        let dependents = {
            let task = guard
                .tasks
                .get_mut(tid)
                .ok_or_else(|| anyhow!("task not found: {}", tid))?;
            if !matches!(task.status, TaskStatus::Pending | TaskStatus::InProgress) {
                bail!("cannot complete task '{}' in status {:?}", tid, task.status);
            }
            task.status = TaskStatus::Completed;
            task.updated_at = Utc::now().to_rfc3339();
            task.dependents.clone()
        };
        cascade_recovery(&mut guard.tasks, &dependents);
        guard.events.push(TaskDagEvent {
            event_type: "task_completed".to_string(),
            task_id: tid.to_string(),
            replacement_task_id: None,
            details: format!("Task '{}' completed", tid),
            timestamp: Utc::now().to_rfc3339(),
        });
        Ok(guard.tasks.get(tid).cloned().unwrap())
    }

    pub fn handle_merge_success(&self, task_id: &str) -> Result<AgentTask> {
        let tid = task_id.trim();
        let mut guard = self.inner.write().unwrap();
        let task = guard
            .tasks
            .get_mut(tid)
            .ok_or_else(|| anyhow!("task not found: {}", tid))?;
        if task.status != TaskStatus::BlockedOnMerge {
            return Ok(task.clone());
        }
        task.status = TaskStatus::Completed;
        task.updated_at = Utc::now().to_rfc3339();
        let dependents = task.dependents.clone();
        cascade_recovery(&mut guard.tasks, &dependents);
        guard.events.push(TaskDagEvent {
            event_type: "merge_completed".to_string(),
            task_id: tid.to_string(),
            replacement_task_id: None,
            details: format!("Merge-gated task '{}' completed", tid),
            timestamp: Utc::now().to_rfc3339(),
        });
        Ok(guard.tasks.get(tid).cloned().unwrap())
    }

    pub fn handle_task_failure(&self, task_id: &str, reason: Option<&str>) -> Result<AgentTask> {
        let tid = task_id.trim();
        let safe_reason = reason
            .map(|r| r.trim())
            .filter(|r| !r.is_empty())
            .unwrap_or("Task failed")
            .chars()
            .take(500)
            .collect::<String>();

        let mut guard = self.inner.write().unwrap();
        let failed = guard
            .tasks
            .get(tid)
            .cloned()
            .ok_or_else(|| anyhow!("task not found: {}", tid))?;

        if !failed.status.is_active() {
            bail!("cannot fail task '{}' in status {:?}", tid, failed.status);
        }

        if failed.retry_count < failed.max_retries {
            let next_retry = failed.retry_count + 1;
            let base_id = tid.split(":retry:").next().unwrap_or(tid);
            let replacement_id = format!("{base_id}:retry:{next_retry}");
            let mut replacement = AgentTask {
                id: replacement_id.clone(),
                title: failed.title.clone(),
                owner_agent: failed.owner_agent.clone(),
                status: TaskStatus::Pending,
                retry_count: next_retry,
                max_retries: failed.max_retries,
                depends_on: failed.depends_on.clone(),
                dependents: failed.dependents.clone(),
                replacement_task_id: None,
                failure_reason: Some(safe_reason.clone()),
                updated_at: Utc::now().to_rfc3339(),
            };

            // Re-point upstream -> replacement
            for up_id in &failed.depends_on {
                if let Some(up) = guard.tasks.get_mut(up_id) {
                    up.dependents.retain(|x| x != tid);
                    if !up.dependents.contains(&replacement_id) {
                        up.dependents.push(replacement_id.clone());
                    }
                    up.updated_at = Utc::now().to_rfc3339();
                }
            }
            // Re-point downstream -> depends on replacement
            for down_id in &failed.dependents {
                if let Some(down) = guard.tasks.get_mut(down_id) {
                    down.depends_on.retain(|x| x != tid);
                    if !down.depends_on.contains(&replacement_id) {
                        down.depends_on.push(replacement_id.clone());
                    }
                    down.updated_at = Utc::now().to_rfc3339();
                }
            }
            replacement.depends_on.sort();
            replacement.dependents.sort();

            if let Some(orig) = guard.tasks.get_mut(tid) {
                orig.status = TaskStatus::Superseded;
                orig.replacement_task_id = Some(replacement_id.clone());
                orig.failure_reason = Some(safe_reason.clone());
                orig.depends_on.clear();
                orig.dependents.clear();
                orig.updated_at = Utc::now().to_rfc3339();
            }

            guard.tasks.insert(replacement_id.clone(), replacement.clone());
            guard.events.push(TaskDagEvent {
                event_type: "task_retried".to_string(),
                task_id: tid.to_string(),
                replacement_task_id: Some(replacement_id),
                details: safe_reason,
                timestamp: Utc::now().to_rfc3339(),
            });
            return Ok(replacement);
        }

        let dependents = failed.dependents.clone();
        if let Some(orig) = guard.tasks.get_mut(tid) {
            orig.status = TaskStatus::BlockedEscalated;
            orig.failure_reason = Some(safe_reason.clone());
            orig.updated_at = Utc::now().to_rfc3339();
        }
        cascade_escalation(&mut guard.tasks, &dependents);
        guard.events.push(TaskDagEvent {
            event_type: "task_escalated".to_string(),
            task_id: tid.to_string(),
            replacement_task_id: None,
            details: safe_reason,
            timestamp: Utc::now().to_rfc3339(),
        });
        Ok(guard.tasks.get(tid).cloned().unwrap())
    }

    pub fn handle_task_rescue(&self, task_id: &str) -> Result<AgentTask> {
        let tid = task_id.trim();
        let mut guard = self.inner.write().unwrap();
        let dependents = {
            let task = guard
                .tasks
                .get_mut(tid)
                .ok_or_else(|| anyhow!("task not found: {}", tid))?;
            if task.status != TaskStatus::BlockedEscalated {
                return Ok(task.clone());
            }
            task.status = TaskStatus::Completed;
            task.updated_at = Utc::now().to_rfc3339();
            task.dependents.clone()
        };
        cascade_recovery(&mut guard.tasks, &dependents);
        guard.events.push(TaskDagEvent {
            event_type: "task_rescued".to_string(),
            task_id: tid.to_string(),
            replacement_task_id: None,
            details: format!("Task '{}' rescued -> completed", tid),
            timestamp: Utc::now().to_rfc3339(),
        });
        Ok(guard.tasks.get(tid).cloned().unwrap())
    }
}

fn is_reachable(tasks: &BTreeMap<String, AgentTask>, start_id: &str, target_id: &str) -> bool {
    let mut queue = VecDeque::new();
    let mut visited = BTreeSet::new();
    queue.push_back(start_id.to_string());
    while let Some(curr) = queue.pop_front() {
        if !visited.insert(curr.clone()) {
            continue;
        }
        if curr == target_id {
            return true;
        }
        if let Some(t) = tasks.get(&curr) {
            for dep in &t.dependents {
                queue.push_back(dep.clone());
            }
        }
    }
    false
}

fn cascade_escalation(tasks: &mut BTreeMap<String, AgentTask>, initial_dependents: &[String]) {
    let mut queue: VecDeque<String> = initial_dependents.iter().cloned().collect();
    let mut visited = BTreeSet::new();
    while let Some(id) = queue.pop_front() {
        if !visited.insert(id.clone()) {
            continue;
        }
        let next_deps = if let Some(t) = tasks.get_mut(&id) {
            if t.status.is_active() {
                t.status = TaskStatus::BlockedUpstreamEscalation;
                t.updated_at = Utc::now().to_rfc3339();
                t.dependents.clone()
            } else {
                Vec::new()
            }
        } else {
            Vec::new()
        };
        for dep in next_deps {
            queue.push_back(dep);
        }
    }
}

fn cascade_recovery(tasks: &mut BTreeMap<String, AgentTask>, initial_dependents: &[String]) {
    let mut queue: VecDeque<String> = initial_dependents.iter().cloned().collect();
    let mut visited = BTreeSet::new();
    while let Some(id) = queue.pop_front() {
        if !visited.insert(id.clone()) {
            continue;
        }
        let ready = {
            let Some(t) = tasks.get(&id) else { continue };
            t.status == TaskStatus::BlockedUpstreamEscalation
                && t.depends_on.iter().all(|up_id| {
                    tasks
                        .get(up_id)
                        .is_some_and(|up| up.status == TaskStatus::Completed)
                })
        };
        if ready {
            let next_deps = if let Some(t) = tasks.get_mut(&id) {
                t.status = TaskStatus::Pending;
                t.updated_at = Utc::now().to_rfc3339();
                t.dependents.clone()
            } else {
                Vec::new()
            };
            for dep in next_deps {
                queue.push_back(dep);
            }
        }
    }
}
