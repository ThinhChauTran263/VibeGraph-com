/**
 * GLSL ES 3.00 shaders for VibeGraph's 6-pass instanced WebGL2 renderer:
 * 1. Soft Cluster Territory Discs (overview LOD)
 * 2. Adaptive Tessellated Quadratic Bezier Edge Ribbons + Flow Pulse (zero overdraw)
 * 3. Analytical SDF Antialiased Directional Arrowheads
 * 4. Razor-Sharp `fwidth()` SDF Nodes + Crisp Rim + Concentric Selection/Hover Rings
 */

// ── 1. Cluster Territory Discs & Layered Architectural Module Frames ─────────
export const CLUSTER_VERT_SHADER = /* glsl */ `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_quad;
layout(location = 1) in vec2 a_center;
layout(location = 2) in vec2 a_extent;   // x = radius (or halfW), y = 0 (circle) or halfH (rounded box)
layout(location = 3) in vec3 a_color;

uniform vec2 u_camCenter;
uniform float u_zoom;
uniform vec2 u_viewport;
uniform float u_fade;

out vec2 v_localPx;
out vec2 v_halfSizePx;
out vec3 v_color;
out float v_fade;

void main() {
  vec2 screenCenter = (a_center - u_camCenter) * u_zoom + u_viewport * 0.5;
  bool isBox = a_extent.y > 0.001;
  vec2 extPx = isBox ? (a_extent * u_zoom) : vec2(a_extent.x * u_zoom, a_extent.x * u_zoom);
  if (max(extPx.x, extPx.y) < 8.0 || u_fade <= 0.005) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }
  vec2 span = extPx + vec2(4.0);
  if (
    screenCenter.x + span.x < 0.0 || screenCenter.x - span.x > u_viewport.x ||
    screenCenter.y + span.y < 0.0 || screenCenter.y - span.y > u_viewport.y
  ) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }
  vec2 localPx = a_quad * span;
  vec2 sPos = screenCenter + localPx;
  vec2 ndc = vec2((sPos.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (sPos.y / u_viewport.y) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
  v_localPx = localPx;
  v_halfSizePx = isBox ? extPx : vec2(extPx.x, 0.0);
  v_color = a_color;
  v_fade = u_fade;
}
`

export const CLUSTER_FRAG_SHADER = /* glsl */ `#version 300 es
precision highp float;

uniform float u_fillAlpha;
uniform float u_borderAlpha;

in vec2 v_localPx;
in vec2 v_halfSizePx;
in vec3 v_color;
in float v_fade;

out vec4 fragColor;

void main() {
  if (v_halfSizePx.y > 0.001) {
    // Crisp analytical SDF rounded rectangle for Layered architectural module blocks
    float cornerR = min(10.0, min(v_halfSizePx.x, v_halfSizePx.y) * 0.32);
    vec2 q = abs(v_localPx) - (v_halfSizePx - vec2(cornerR));
    float sd = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - cornerR;
    float aa = max(0.5, fwidth(sd));
    float fillMask = 1.0 - smoothstep(-aa, aa, sd);
    float borderMask = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(sd));
    float a = max(fillMask * u_fillAlpha, borderMask * u_borderAlpha) * v_fade;
    if (a <= 0.002) discard;
    fragColor = vec4(v_color, a);
    return;
  }

  float rPx = v_halfSizePx.x;
  float d = length(v_localPx);
  float aa = max(0.5, fwidth(d));
  float radialNorm = clamp(d / max(rPx, 1.0), 0.0, 1.0);
  float fillMask = 1.0 - smoothstep(rPx - aa, rPx + aa, d);
  // Subtle nebula radial gradient: richer luminous atmosphere toward orbital rim
  float nebulaGrad = mix(0.62, 1.15, radialNorm * radialNorm);
  float borderMask = 1.0 - smoothstep(1.1 - aa, 1.1 + aa, abs(d - rPx));
  float a = max(fillMask * u_fillAlpha * nebulaGrad, borderMask * u_borderAlpha) * v_fade;
  if (a <= 0.002) discard;
  fragColor = vec4(v_color, a);
}
`

// ── 2. Instanced Quadratic Bezier Edge Ribbons (Zero Overdraw + Analytical AA) ──
export const EDGE_VERT_SHADER = /* glsl */ `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_ribbon;       // x = t in [0,1], y = side in {-1, +1}
layout(location = 1) in vec2 a_srcPos;
layout(location = 2) in vec2 a_dstPos;
layout(location = 3) in vec4 a_geom;         // x = curvature, y = srcWorldR, z = dstWorldR, w = halfWidthPx
layout(location = 4) in vec4 a_color;        // rgb + alpha
layout(location = 5) in vec2 a_fx;           // x = pulseSpeed, y = arrowTrimPx

uniform vec2 u_camCenter;
uniform float u_zoom;
uniform vec2 u_viewport;
uniform float u_nodeScale;
uniform float u_minNodeR;
uniform float u_maxNodeR;
uniform float u_curveStrength;
uniform float u_arrowTrimScale;
uniform float u_dimBlend;
uniform vec3 u_dimTargetRgb;
uniform float u_alphaScale;

out float v_dist;
out float v_halfWidth;
out float v_t;
out vec4 v_color;
out float v_pulse;

void main() {
  if (a_color.a <= 0.004) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }

  vec2 p0 = (a_srcPos - u_camCenter) * u_zoom + u_viewport * 0.5;
  vec2 p2 = (a_dstPos - u_camCenter) * u_zoom + u_viewport * 0.5;
  vec2 chord = p2 - p0;
  float len = length(chord);

  float curv = a_geom.x * u_curveStrength;
  float arcFactor = sqrt(1.0 + 4.0 * curv * curv);

  bool isPolylineSeg = a_geom.y <= 0.001 && a_geom.z <= 0.001;
  float rSrc = a_geom.y > 0.001 ? clamp(a_geom.y * u_nodeScale * u_zoom, u_minNodeR, u_maxNodeR) : 0.0;
  float rDst = a_geom.z > 0.001 ? clamp(a_geom.z * u_nodeScale * u_zoom, u_minNodeR, u_maxNodeR) : 0.0;
  float activeArrowTrim = a_fx.y * u_arrowTrimScale;
  float trimStart = rSrc > 0.001 ? max(0.0, rSrc - 0.5) : 0.0;
  float trimEnd = activeArrowTrim > 0.001
    ? (rDst + activeArrowTrim)
    : (rDst > 0.001 ? max(0.0, rDst - 0.5) : 0.0);

  if (len * arcFactor <= trimStart + trimEnd + (isPolylineSeg ? 0.12 : 1.0)) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }

  // Seamless overlap for Holten cubic B-spline polyline segments (eliminates hairline cracks at bends)
  if (isPolylineSeg && len > 1e-4) {
    vec2 segDir = chord / len;
    p0 -= segDir * 0.35;
    p2 += segDir * 0.35;
    chord = p2 - p0;
    len = length(chord);
  }

  // Quick viewport frustum reject
  float margin = 64.0 + len * abs(curv) * 0.6;
  if (
    max(p0.x, p2.x) < -margin ||
    min(p0.x, p2.x) > u_viewport.x + margin ||
    max(p0.y, p2.y) < -margin ||
    min(p0.y, p2.y) > u_viewport.y + margin
  ) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }

  vec2 mid = (p0 + p2) * 0.5;
  vec2 cp = mid + vec2(-chord.y, chord.x) * curv;

  float denom = max(len * arcFactor, 1e-4);
  float tStart = clamp(trimStart / denom, 0.0, 0.46);
  float tEnd = clamp(1.0 - trimEnd / denom, 0.54, 1.0);
  float t = mix(tStart, tEnd, a_ribbon.x);
  float omt = 1.0 - t;

  vec2 pos = omt * omt * p0 + 2.0 * omt * t * cp + t * t * p2;
  vec2 tanVec = 2.0 * omt * (cp - p0) + 2.0 * t * (p2 - cp);
  float tanLen = max(length(tanVec), 1e-4);
  vec2 normal = vec2(-tanVec.y, tanVec.x) / tanLen;

  float halfW = a_geom.w;
  float feather = 1.1;
  float offset = a_ribbon.y * (halfW + feather);
  vec2 sPos = pos + normal * offset;
  vec2 ndc = vec2((sPos.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (sPos.y / u_viewport.y) * 2.0);

  gl_Position = vec4(ndc, 0.0, 1.0);
  v_dist = offset;
  v_halfWidth = halfW;
  v_t = a_ribbon.x;
  v_color = vec4(mix(a_color.rgb, u_dimTargetRgb, u_dimBlend), a_color.a * u_alphaScale);
  v_pulse = a_fx.x;
}
`

export const EDGE_FRAG_SHADER = /* glsl */ `#version 300 es
precision highp float;

uniform float u_time;

in float v_dist;
in float v_halfWidth;
in float v_t;
in vec4 v_color;
in float v_pulse;

out vec4 fragColor;

void main() {
  float d = abs(v_dist);
  float aa = max(0.35, fwidth(d));
  float cov = 1.0 - smoothstep(v_halfWidth - aa, v_halfWidth + aa, d);
  if (cov <= 0.003) discard;

  // Subtle luminous silk filament centerline richness
  float coreT = 1.0 - smoothstep(0.0, max(v_halfWidth, 0.35), d);
  vec3 rgb = min(vec3(1.0), v_color.rgb * (1.0 + 0.12 * coreT));
  float alpha = v_color.a * cov;

  if (v_pulse > 0.01) {
    float wave = fract(v_t * 1.6 - u_time * v_pulse);
    float glow = smoothstep(0.68, 0.92, wave) * (1.0 - smoothstep(0.92, 1.0, wave));
    rgb = mix(rgb, vec3(1.0), glow * 0.55);
    alpha = min(1.0, alpha + glow * 0.25 * cov);
  }

  fragColor = vec4(rgb, alpha);
}
`

// ── 3. Analytical SDF Antialiased Directional Arrowheads ─────────────────────
export const ARROW_VERT_SHADER = /* glsl */ `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_quad;       // [-1, 1]^2
layout(location = 1) in vec2 a_srcPos;
layout(location = 2) in vec2 a_dstPos;
layout(location = 3) in vec4 a_geom;       // x = curvature, y = srcWorldR, z = dstWorldR, w = halfWidthPx
layout(location = 4) in vec4 a_color;

uniform vec2 u_camCenter;
uniform float u_zoom;
uniform vec2 u_viewport;
uniform float u_nodeScale;
uniform float u_minNodeR;
uniform float u_maxNodeR;
uniform float u_curveStrength;

out vec2 v_localPx;
out vec2 v_arrowDims;
out vec4 v_color;

void main() {
  if (a_color.a <= 0.05) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }

  vec2 p0 = (a_srcPos - u_camCenter) * u_zoom + u_viewport * 0.5;
  vec2 p2 = (a_dstPos - u_camCenter) * u_zoom + u_viewport * 0.5;
  vec2 chord = p2 - p0;
  float len = length(chord);

  float rSrc = clamp(a_geom.y * u_nodeScale * u_zoom, u_minNodeR, u_maxNodeR);
  float rDst = clamp(a_geom.z * u_nodeScale * u_zoom, u_minNodeR, u_maxNodeR);
  float arrowLen = clamp(5.6 + a_geom.w * 2.2, 6.2, 9.2);
  float arrowHalfW = arrowLen * 0.44;

  if (len <= rSrc + rDst + arrowLen + 3.0) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }

  float curv = a_geom.x * u_curveStrength;
  float arcFactor = sqrt(1.0 + 4.0 * curv * curv);
  vec2 mid = (p0 + p2) * 0.5;
  vec2 cp = mid + vec2(-chord.y, chord.x) * curv;

  float tTip = clamp(1.0 - (rDst + 0.6) / max(len * arcFactor, 1e-4), 0.5, 0.995);
  float omt = 1.0 - tTip;
  vec2 tipPos = omt * omt * p0 + 2.0 * omt * tTip * cp + tTip * tTip * p2;

  // Screen viewport reject
  if (
    tipPos.x < -20.0 || tipPos.x > u_viewport.x + 20.0 ||
    tipPos.y < -20.0 || tipPos.y > u_viewport.y + 20.0
  ) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }

  vec2 tanVec = 2.0 * omt * (cp - p0) + 2.0 * tTip * (p2 - cp);
  vec2 dir = normalize(tanVec);
  vec2 perp = vec2(-dir.y, dir.x);

  float lx = mix(-arrowLen - 2.0, 2.0, a_quad.x * 0.5 + 0.5);
  float ly = a_quad.y * (arrowHalfW + 2.0);
  vec2 sPos = tipPos + dir * lx + perp * ly;
  vec2 ndc = vec2((sPos.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (sPos.y / u_viewport.y) * 2.0);

  gl_Position = vec4(ndc, 0.0, 1.0);
  v_localPx = vec2(lx, ly);
  v_arrowDims = vec2(arrowLen, arrowHalfW);
  v_color = a_color;
}
`

export const ARROW_FRAG_SHADER = /* glsl */ `#version 300 es
precision highp float;

in vec2 v_localPx;
in vec2 v_arrowDims;
in vec4 v_color;

out vec4 fragColor;

// Exact signed distance to a sleek isosceles arrow triangle with tip at (0,0) pointing +X
float sdArrow(vec2 p, float len, float halfW) {
  vec2 q = vec2(p.x, abs(p.y));
  // Slanted upper edge from (0,0) to (-len, halfW)
  vec2 e = vec2(-len, halfW);
  vec2 w = q - e * clamp(dot(q, e) / dot(e, e), 0.0, 1.0);
  // Base edge at x = -len
  vec2 b = vec2(q.x + len, max(0.0, q.y - halfW));
  float d = min(dot(w, w), dot(b, b));
  // Signed inside test
  float inside = max(q.x * halfW + q.y * len, -q.x - len);
  return (inside <= 0.0 ? -1.0 : 1.0) * sqrt(d);
}

void main() {
  float sd = sdArrow(v_localPx, v_arrowDims.x, v_arrowDims.y);
  float aa = max(0.35, fwidth(sd));
  float cov = 1.0 - smoothstep(-aa, aa, sd);
  if (cov <= 0.004) discard;
  fragColor = vec4(v_color.rgb, v_color.a * cov);
}
`

// ── 4. Razor-Sharp fwidth() SDF Node Disc + Rim + Concentric Selection Ring ──
export const NODE_VERT_SHADER = /* glsl */ `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_quad;        // [-1, 1]^2
layout(location = 1) in vec2 a_pos;
layout(location = 2) in float a_worldRadius;
layout(location = 3) in vec4 a_color;       // rgb + alpha
layout(location = 4) in vec2 a_state;       // x = ringStrength [0..1], y = emphasisScale

uniform vec2 u_camCenter;
uniform float u_zoom;
uniform vec2 u_viewport;
uniform float u_nodeScale;
uniform float u_minNodeR;
uniform float u_maxNodeR;
uniform float u_dimBlend;
uniform vec3 u_dimTargetRgb;
uniform float u_alphaScale;

out vec2 v_localPx;
out float v_radiusPx;
out vec4 v_color;
out float v_ringStrength;

void main() {
  if (a_color.a <= 0.004) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }

  vec2 screenPos = (a_pos - u_camCenter) * u_zoom + u_viewport * 0.5;
  float rPx = clamp(a_worldRadius * u_nodeScale * u_zoom, u_minNodeR, u_maxNodeR) * a_state.y;
  float ringPad = a_state.x > 0.01 ? clamp(4.0 + rPx * 0.14, 5.0, 8.5) : 2.0;
  float span = rPx + ringPad;

  if (
    screenPos.x + span < 0.0 || screenPos.x - span > u_viewport.x ||
    screenPos.y + span < 0.0 || screenPos.y - span > u_viewport.y
  ) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }

  vec2 localPx = a_quad * span;
  vec2 sPos = screenPos + localPx;
  vec2 ndc = vec2((sPos.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (sPos.y / u_viewport.y) * 2.0);

  gl_Position = vec4(ndc, 0.0, 1.0);
  v_localPx = localPx;
  v_radiusPx = rPx;
  v_color = vec4(mix(a_color.rgb, u_dimTargetRgb, u_dimBlend), a_color.a * u_alphaScale);
  v_ringStrength = a_state.x;
}
`

export const NODE_FRAG_SHADER = /* glsl */ `#version 300 es
precision highp float;

uniform vec4 u_ringInnerColor;
uniform vec4 u_ringOuterColor;
uniform vec4 u_hoverRingColor;
uniform float u_rimDarken;

in vec2 v_localPx;
in float v_radiusPx;
in vec4 v_color;
in float v_ringStrength;

out vec4 fragColor;

void main() {
  float d = length(v_localPx);
  float r = v_radiusPx;
  float aa = max(0.32, fwidth(d));

  // Crisp analytical disc coverage
  float discCov = 1.0 - smoothstep(r - aa, r + aa, d);

  // Subtle top-left shading + inner focal star luminance + crisp 1px outer rim
  vec2 nUv = v_localPx / max(r, 1.0);
  float radialT = clamp(d / max(r, 1.0), 0.0, 1.0);
  float coreGleam = r >= 5.0 ? (1.0 - radialT * radialT) * 0.065 : 0.0;
  float sheen = clamp(1.0 - nUv.y * 0.08 - nUv.x * 0.04 + coreGleam, 0.90, 1.11);
  vec3 fillRgb = min(vec3(1.0), v_color.rgb * sheen);

  // Suppress dark inner rim when a highlight ring hugs the node so fill meets ring seamlessly
  if (r >= 2.8 && v_ringStrength < 0.99) {
    float rimW = clamp(r * 0.085, 0.7, 1.3);
    float rimT = smoothstep(r - rimW - aa, r - rimW + aa, d);
    vec3 rimRgb = v_color.rgb * (1.0 - u_rimDarken);
    fillRgb = mix(fillRgb, rimRgb, rimT * 0.85 * (1.0 - v_ringStrength));
  }

  vec4 outCol = vec4(fillRgb, v_color.a * discCov);

  // Flush perimeter-fitted selection / hover ring (ZERO detached gap at every zoom level)
  if (v_ringStrength > 0.01) {
    float ringW = clamp(0.95 + r * 0.065, 1.1, 2.5) * mix(0.76, 1.0, v_ringStrength);
    float innerOverlap = min(r * 0.25, max(0.55, aa * 1.1));
    float innerEdge = max(0.0, r - innerOverlap);
    float outerEdge = r + ringW;

    float ringIn = smoothstep(innerEdge - aa, innerEdge + aa, d);
    float ringOut = 1.0 - smoothstep(outerEdge - aa, outerEdge + aa, d);
    float ringCov = ringIn * ringOut;

    vec4 ringBase = v_ringStrength > 0.8 ? u_ringInnerColor : u_hoverRingColor;
    float ringAlpha = clamp(ringBase.a * min(1.0, v_ringStrength * 1.35), 0.0, 1.0);

    // Exact Porter-Duff ring OVER disc: zero seam or alpha trench at d = r
    float srcA = ringAlpha * ringCov;
    if (srcA > 0.002) {
      float dstA = outCol.a;
      float compA = srcA + dstA * (1.0 - srcA);
      vec3 compRgb = (ringBase.rgb * srcA + outCol.rgb * dstA * (1.0 - srcA)) / max(compA, 1e-4);
      outCol = vec4(compRgb, compA);
    }

    // Velvety flush outer aura kissing outerEdge strictly for selected node (zero detached ring)
    if (v_ringStrength > 0.8) {
      float glowW = clamp(1.3 + r * 0.05, 1.5, 2.6);
      float glowFalloff = 1.0 - smoothstep(outerEdge - aa, outerEdge + glowW, d);
      float glowA = u_ringOuterColor.a * 0.48 * glowFalloff * glowFalloff;
      if (glowA > 0.002) {
        float fgA = outCol.a;
        float combA = fgA + glowA * (1.0 - fgA);
        vec3 combRgb = (outCol.rgb * fgA + u_ringOuterColor.rgb * glowA * (1.0 - fgA)) / max(combA, 1e-4);
        outCol = vec4(combRgb, combA);
      }
    }
  }

  if (outCol.a <= 0.003) discard;
  fragColor = outCol;
}
`

// ── 5. Cosmograph Additive Analytical Gaussian Star-Halo Glow Pass ───────────
export const NODE_GLOW_VERT_SHADER = /* glsl */ `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_quad;        // [-1, 1]^2
layout(location = 1) in vec2 a_pos;
layout(location = 2) in float a_worldRadius;
layout(location = 3) in vec4 a_color;       // rgb + alpha
layout(location = 4) in vec2 a_state;       // x = ringStrength, y = emphasisScale

uniform vec2 u_camCenter;
uniform float u_zoom;
uniform vec2 u_viewport;
uniform float u_nodeScale;
uniform float u_minNodeR;
uniform float u_maxNodeR;

out vec2 v_uv;
out vec4 v_color;
out float v_sizeBoost;

void main() {
  if (a_color.a <= 0.004) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }

  vec2 screenPos = (a_pos - u_camCenter) * u_zoom + u_viewport * 0.5;
  float rPx = clamp(a_worldRadius * u_nodeScale * u_zoom, u_minNodeR, u_maxNodeR) * a_state.y;
  float haloR = max(rPx * 3.0, 7.5);

  if (
    screenPos.x + haloR < 0.0 || screenPos.x - haloR > u_viewport.x ||
    screenPos.y + haloR < 0.0 || screenPos.y - haloR > u_viewport.y
  ) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }

  vec2 sPos = screenPos + a_quad * haloR;
  vec2 ndc = vec2((sPos.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (sPos.y / u_viewport.y) * 2.0);

  gl_Position = vec4(ndc, 0.0, 1.0);
  v_uv = a_quad;
  v_color = a_color;
  v_sizeBoost = clamp((a_worldRadius - 7.0) / 16.0, 0.0, 1.0);
}
`

export const NODE_GLOW_FRAG_SHADER = /* glsl */ `#version 300 es
precision highp float;

in vec2 v_uv;
in vec4 v_color;
in float v_sizeBoost;

out vec4 fragColor;

void main() {
  float r2 = dot(v_uv, v_uv);
  if (r2 >= 1.0) discard;

  // Smooth analytical Gaussian star halo (exp(-r^2 * 4.2)) with soft circular perimeter feather
  float gauss = exp(-r2 * 4.2) * (1.0 - smoothstep(0.72, 1.0, r2));
  float peakAlpha = mix(0.22, 0.38, v_sizeBoost);
  vec3 glowRgb = min(vec3(1.0), v_color.rgb * 1.12);
  float a = gauss * peakAlpha * v_color.a;
  if (a <= 0.002) discard;

  fragColor = vec4(glowRgb, a);
}
`
