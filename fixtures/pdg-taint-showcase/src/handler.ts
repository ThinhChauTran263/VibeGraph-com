import { execSync } from 'child_process';
import DOMPurify from 'dompurify';

export function runDiagnostic(commandArg: string): string {
  return execSync(commandArg).toString();
}

export function handleUserQuery(req: any, res: any, db: any): void {
  const userId = req.query;
  if (userId) {
    const sql = 'SELECT * FROM users WHERE id = ' + userId;
    const rows = db.query(sql);
    res.send(rows);
  }
}

export function forwardShellCommand(req: any): string {
  const cmd = req.body;
  return runDiagnostic(cmd);
}

export function renderSafeProfile(req: any, res: any): void {
  const rawBio = req.body;
  const cleanBio = DOMPurify.sanitize(rawBio);
  res.send(cleanBio);
}
