// Drawing a floor plan over the scan: walls, doors, windows and room names traced by hand on
// top of the x-ray or any other view. The page (tool.html) owns the scan, the view and the
// canvas; this file owns the drawing and reads the page's plan, rect(), toScreen() and draw().
//
// The drawing is kept in the scan's own coordinates, in metres, so it stays in place when the
// scan is cropped or shown in full again. It is saved in this browser under the scan's name.
"use strict";
const Draft = (() => {
  const empty = () => ({ walls: [], opens: [], labels: [] });
  let d = empty(), tool = null, chain = null, hover = null, snapped = false, history = [], nextId = 1;
  const widths = { door: 0.8, window: 1.2 };
  let wallThickness = 0.1;
  const $ = id => document.getElementById(id);
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const perMetre = r => r.w / (plan.w * plan.res);

  // ---------- Saving ----------
  const turn = (p, deg) => { const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a); return [p[0] * c - p[1] * s, p[0] * s + p[1] * c]; };
  const key = () => "surwayplan.draft:" + baseName;
  function mapPoints(src, f) {
    return {
      walls: src.walls.map(w => ({ ...w, a: f(w.a), b: f(w.b) })),
      opens: src.opens.map(o => ({ ...o })),
      labels: src.labels.map(l => ({ ...l, p: f(l.p) }))
    };
  }
  function save() {
    try {
      if (count()) localStorage.setItem(key(), JSON.stringify(mapPoints(d, p => turn(p, plan.rotation))));
      else localStorage.removeItem(key());
    } catch (e) { /* storage full or switched off: the drawing still works for this visit */ }
    refresh();
  }
  // Called each time a scan is opened, cropped or shown in full.
  function open() {
    d = empty(); chain = null; hover = null; history = [];
    try {
      const kept = JSON.parse(localStorage.getItem(key()) || "null");
      if (kept && kept.walls) d = mapPoints(kept, p => turn(p, -plan.rotation));
    } catch (e) { d = empty(); }
    nextId = 1 + Math.max(0, ...d.walls.map(w => w.id), ...d.opens.map(o => o.id), ...d.labels.map(l => l.id));
    $("drawBar").hidden = false;
    refresh();
  }
  const count = () => d.walls.length + d.labels.length;
  function commit(change) { history.push(JSON.stringify(d)); if (history.length > 100) history.shift(); change(); save(); }
  function undo() { if (!history.length) return; d = JSON.parse(history.pop()); chain = null; save(); draw(); }
  function clear() { if (count() && confirm("Remove everything you have drawn on this scan?")) { commit(() => { d = empty(); }); chain = null; draw(); } }

  // ---------- Toolbar ----------
  const HELP = {
    wall: "Wall: click each corner in turn. Lines snap square and to corners; hold Shift to draw at any angle. Double-click or press Esc to finish.",
    door: "Door: click on a wall you have drawn. Click the door again to turn its swing.",
    window: "Window: click on a wall you have drawn.",
    label: "Room name: click inside a room.",
    erase: "Erase: click a wall, door, window or name to remove it."
  };
  function setTool(next) {
    tool = next === tool ? null : next; chain = null; hover = null;
    if (tool && typeof stopOtherModes === "function") stopOtherModes();
    if (tool === "door" || tool === "window") $("openW").value = Math.round(widths[tool] * 1000);
    document.querySelectorAll("#drawBar [data-tool]").forEach(b => b.classList.toggle("on", b.dataset.tool === tool));
    canvas.classList.toggle("measure", !!tool);
    draw();
  }
  function refresh() {
    $("undo").disabled = !history.length;
    $("clearDraft").disabled = !count();
    $("exportsDraft").hidden = !count();
    const b = document.querySelector('[data-layer="draft"]'); if (b) b.textContent = "My drawing" + (d.walls.length ? " (" + d.walls.length + ")" : "");
  }
  function caption() { return tool ? HELP[tool] : null; }
  function setup() {
    document.querySelectorAll("#drawBar [data-tool]").forEach(b => (b.onclick = () => { if (plan) setTool(b.dataset.tool); }));
    $("undo").onclick = undo; $("clearDraft").onclick = clear;
    $("wallT").onchange = e => { wallThickness = +e.target.value; };
    $("openW").onchange = e => { const v = Math.min(6000, Math.max(300, +e.target.value || 800)); e.target.value = v; if (tool === "door" || tool === "window") widths[tool] = v / 1000; };
    document.addEventListener("keydown", e => {
      if (e.target.matches("input, textarea, select")) return;
      if (e.key === "Escape") { if (chain) { chain = null; draw(); } else if (tool) setTool(null); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); undo(); }
    });
    canvas.addEventListener("dblclick", () => { if (tool === "wall") { chain = null; draw(); } });
    $("labelForm").onsubmit = () => {
      const text = $("labelText").value.trim(), at = $("labelBox").at;
      if (text && at) { commit(() => d.labels.push({ id: nextId++, p: at, text: text.slice(0, 40) })); draw(); }
    };
  }

  // ---------- Geometry ----------
  function along(w) { const len = dist(w.a, w.b) || 1e-9; return { len, u: [(w.b[0] - w.a[0]) / len, (w.b[1] - w.a[1]) / len] }; }
  const at = (w, t, off = 0) => { const { u } = along(w); return [w.a[0] + u[0] * t - u[1] * off, w.a[1] + u[1] * t + u[0] * off]; };
  function nearestWall(p, reach) {
    let best = null;
    for (const w of d.walls) {
      const { len, u } = along(w), t = Math.max(0, Math.min(len, (p[0] - w.a[0]) * u[0] + (p[1] - w.a[1]) * u[1]));
      const gap = dist(p, at(w, t));
      if (gap <= reach && (!best || gap < best.gap)) best = { wall: w, t, gap, len };
    }
    return best;
  }
  // Where a click lands when drawing a wall: square to the last corner, then onto a corner or a
  // wall that is close by, so rooms close up cleanly.
  function snap(p, r, free) {
    const reach = 10 / perMetre(r);
    let q = [p[0], p[1]]; snapped = false;
    if (chain && !free) {
      const dx = Math.abs(q[0] - chain[0]), dy = Math.abs(q[1] - chain[1]);
      if (dx < dy * 0.14) q[0] = chain[0]; else if (dy < dx * 0.14) q[1] = chain[1];
    }
    let corner = null;
    for (const w of d.walls) for (const e of [w.a, w.b]) if (dist(p, e) < reach && (!corner || dist(p, e) < dist(p, corner))) corner = e;
    if (corner) { snapped = true; return [corner[0], corner[1]]; }
    if (!free) {
      // line up with another corner across the room
      for (const w of d.walls) for (const e of [w.a, w.b]) {
        if (Math.abs(q[0] - e[0]) < reach * 0.6) q[0] = e[0];
        if (Math.abs(q[1] - e[1]) < reach * 0.6) q[1] = e[1];
      }
    }
    const hit = nearestWall(q, reach * 0.8);
    if (hit) { snapped = true; return at(hit.wall, hit.t); }
    return q;
  }

  // ---------- Pointer ----------
  function move(p, e) { if (!tool) return; hover = tool === "wall" ? snap(p, rect(), e.shiftKey) : p; draw(); }
  function click(p, e) {
    const r = rect(), k = perMetre(r);
    if (tool === "wall") {
      const q = snap(p, r, e.shiftKey), closing = snapped;
      if (!chain) { chain = q; }
      else if (dist(chain, q) < 0.05) { chain = null; }
      else { const a = chain; commit(() => d.walls.push({ id: nextId++, a, b: q, t: wallThickness })); chain = closing ? null : q; }
      hover = q;
    } else if (tool === "door" || tool === "window") {
      const hit = nearestWall(p, 14 / k);
      if (!hit) { setStatus("Click on a wall you have drawn. Draw the walls first with the Wall tool.", true); return; }
      const on = d.opens.find(o => o.wall === hit.wall.id && Math.abs(o.at - hit.t) < o.width / 2);
      if (on) { if (on.kind === "door" && tool === "door") commit(() => { on.flip = (on.flip + 1) % 4; }); }
      else {
        const width = Math.min(widths[tool], hit.len - 0.1);
        if (width < 0.3) { setStatus("That wall is too short for an opening.", true); return; }
        const t = Math.max(width / 2 + 0.05, Math.min(hit.len - width / 2 - 0.05, hit.t));
        commit(() => d.opens.push({ id: nextId++, wall: hit.wall.id, kind: tool, at: t, width, flip: 0 }));
      }
      setStatus("");
    } else if (tool === "label") {
      const box = $("labelBox"); box.at = p; $("labelText").value = ""; box.showModal(); $("labelText").focus();
    } else if (tool === "erase") {
      const label = d.labels.find(l => dist(toScreen(l.p, r), toScreen(p, r)) < 18);
      const hit = nearestWall(p, 12 / k);
      if (label) commit(() => { d.labels = d.labels.filter(l => l !== label); });
      else if (hit) {
        const on = d.opens.find(o => o.wall === hit.wall.id && Math.abs(o.at - hit.t) < o.width / 2);
        commit(() => {
          if (on) d.opens = d.opens.filter(o => o !== on);
          else { d.walls = d.walls.filter(w => w !== hit.wall); d.opens = d.opens.filter(o => o.wall !== hit.wall.id); }
        });
      }
    }
    draw();
  }

  // Replaces the drawing with a plan made elsewhere (Claude): walls with ends in metres, and
  // doors and windows as points that are moved onto the nearest wall. One Undo brings the old
  // drawing back.
  function load(made) {
    const tally = { walls: 0, doors: 0, windows: 0, rooms: 0 };
    commit(() => {
      d = empty();
      for (const w of made.walls || []) {
        if (![...w.a, ...w.b].every(Number.isFinite) || dist(w.a, w.b) < 0.1) continue;
        d.walls.push({ id: nextId++, a: w.a, b: w.b, t: [0.1, 0.15, 0.3].includes(w.t) ? w.t : 0.1 }); tally.walls++;
      }
      for (const [kind, list] of [["door", made.doors || []], ["window", made.windows || []]]) for (const o of list) {
        const hit = o.p.every(Number.isFinite) ? nearestWall(o.p, 0.6) : null;
        if (!hit) continue;
        const width = Math.min(Math.max(0.4, o.width || widths[kind]), hit.len - 0.1);
        if (width < 0.3) continue;
        const t = Math.max(width / 2 + 0.05, Math.min(hit.len - width / 2 - 0.05, hit.t));
        if (d.opens.some(x => x.wall === hit.wall.id && Math.abs(x.at - t) < (x.width + width) / 2)) continue;
        d.opens.push({ id: nextId++, wall: hit.wall.id, kind, at: t, width, flip: 0 }); tally[kind + "s"]++;
      }
      for (const r of made.rooms || []) if (r.p.every(Number.isFinite) && String(r.text || "").trim()) { d.labels.push({ id: nextId++, p: r.p, text: String(r.text).trim().slice(0, 40) }); tally.rooms++; }
    });
    chain = null; draw();
    return tally;
  }

  // ---------- The pieces of each wall, with its openings cut out ----------
  function parts(w) {
    const { len } = along(w), half = w.t / 2;
    const opens = d.opens.filter(o => o.wall === w.id).sort((a, b) => a.at - b.at);
    const solid = []; let from = -half;
    for (const o of opens) { solid.push([from, o.at - o.width / 2]); from = o.at + o.width / 2; }
    solid.push([from, len + half]);
    return { solid: solid.filter(s => s[1] - s[0] > 0.001), opens };
  }
  // A door leaf and its swing, as points in plan metres.
  function doorShape(w, o) {
    const hingeT = o.flip & 1 ? o.at + o.width / 2 : o.at - o.width / 2, toward = o.flip & 1 ? -1 : 1, side = o.flip & 2 ? -1 : 1;
    const { u } = along(w), hinge = at(w, hingeT), arc = [];
    for (let i = 0; i <= 14; i++) {
      const a = (i / 14) * Math.PI / 2, c = Math.cos(a) * o.width, s = Math.sin(a) * o.width;
      arc.push([hinge[0] + u[0] * toward * c - u[1] * side * s, hinge[1] + u[1] * toward * c + u[0] * side * s]);
    }
    return { hinge, tip: arc[14], arc, start: Math.atan2(u[1] * toward, u[0] * toward), side: side * toward };
  }

  // ---------- Painting ----------
  // look: "solid" on white paper, "light" over a white view, "dark" over a black x-ray.
  function paint(g, r, unit, look) {
    const k = perMetre(r), S = p => toScreen(p, r);
    const ink = look === "dark" ? "rgba(0,214,255,.85)" : look === "light" ? "rgba(16,32,47,.82)" : "#10202f";
    const glass = look === "dark" ? "#ffd166" : "#0b6fe8", thin = look === "dark" ? "#ffffff" : "#5b6b7b";
    const line = (a, b, width, color) => { const p = S(a), q = S(b); g.strokeStyle = color; g.lineWidth = width; g.beginPath(); g.moveTo(p[0], p[1]); g.lineTo(q[0], q[1]); g.stroke(); };
    g.save(); g.lineCap = "butt"; g.lineJoin = "round";
    for (const w of d.walls) {
      const { solid, opens } = parts(w), width = Math.max(2.5 * unit, w.t * k);
      for (const [a, b] of solid) line(at(w, a), at(w, b), width, ink);
      for (const o of opens) {
        const a = o.at - o.width / 2, b = o.at + o.width / 2, half = w.t / 2;
        if (o.kind === "window") {
          for (const off of [-half, 0, half]) line(at(w, a, off), at(w, b, off), 1.4 * unit, glass);
        } else {
          const s = doorShape(w, o);
          line(s.hinge, s.tip, 1.8 * unit, thin);
          g.strokeStyle = thin; g.lineWidth = 1 * unit; g.beginPath();
          s.arc.forEach((p, i) => { const q = S(p); if (i) g.lineTo(q[0], q[1]); else g.moveTo(q[0], q[1]); });
          g.stroke();
        }
      }
    }
    g.textAlign = "center"; g.textBaseline = "middle"; g.font = "700 " + 13 * unit + "px 'Segoe UI', Arial, sans-serif";
    for (const l of d.labels) {
      const p = S(l.p);
      if (look !== "solid") { g.lineWidth = 4 * unit; g.strokeStyle = look === "dark" ? "rgba(0,0,0,.7)" : "rgba(255,255,255,.85)"; g.strokeText(l.text.toUpperCase(), p[0], p[1]); }
      g.fillStyle = look === "dark" ? "#fff" : "#10202f"; g.fillText(l.text.toUpperCase(), p[0], p[1]);
    }
    g.restore();
  }
  // The wall being drawn, with its length, and the point the next click will land on.
  function preview(g, r) {
    if (!tool || !hover) return;
    const S = p => toScreen(p, r), h = S(hover);
    g.save(); g.strokeStyle = g.fillStyle = "#ff8a00"; g.lineWidth = 2;
    if (tool === "wall") {
      if (chain) {
        const c = S(chain);
        g.setLineDash([7, 5]); g.beginPath(); g.moveTo(c[0], c[1]); g.lineTo(h[0], h[1]); g.stroke(); g.setLineDash([]);
        const label = Math.round(dist(chain, hover) * 1000) + " mm"; g.font = "bold 13px sans-serif";
        const tw = g.measureText(label).width, mx = (c[0] + h[0]) / 2, my = (c[1] + h[1]) / 2 - 16;
        g.fillRect(mx - tw / 2 - 6, my - 11, tw + 12, 22); g.fillStyle = "#fff"; g.textAlign = "left"; g.textBaseline = "alphabetic"; g.fillText(label, mx - tw / 2, my + 4.5); g.fillStyle = "#ff8a00";
        g.beginPath(); g.arc(c[0], c[1], 4, 0, Math.PI * 2); g.fill();
      }
      g.beginPath(); g.arc(h[0], h[1], snapped ? 6 : 4, 0, Math.PI * 2); if (snapped) g.stroke(); else g.fill();
    }
    g.restore();
  }

  // ---------- Downloads ----------
  function image() {
    const k = Math.max(1, Math.min(6, Math.floor(3600 / Math.max(plan.w, plan.h)))), m = 40 * k / 3;
    const c = document.createElement("canvas"); c.width = plan.w * k + 2 * m; c.height = plan.h * k + 2 * m;
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
    const r = { x: m, y: m, w: plan.w * k, h: plan.h * k };
    paint(g, r, k / 1.5, "solid");
    const ppm = perMetre(r), span = plan.w * plan.res, total = span > 40 ? 10 : span > 16 ? 4 : 2, part = total / 4 * ppm, y = c.height - m * 0.7;
    g.fillStyle = g.strokeStyle = "#10202f"; g.lineWidth = 1;
    for (let i = 0; i < 4; i++) { if (i % 2 === 0) g.fillRect(m + i * part, y, part, 4 * k / 3); else g.strokeRect(m + i * part, y, part, 4 * k / 3); }
    g.font = 9 * k / 1.5 + "px Arial, sans-serif"; g.textBaseline = "top"; g.fillText("0", m, y + 6 * k / 3); g.textAlign = "right"; g.fillText(total + " m", m + 4 * part, y + 6 * k / 3);
    return c;
  }
  // CAD file in millimetres: wall faces, door leaves and swings, windows and room names.
  function dxf() {
    const layers = [["A-WALL", 7], ["A-DOOR", 30], ["A-GLAZ", 5], ["A-AREA-IDEN", 2]];
    const f = m => (m * 1000).toFixed(1);
    const out = ["0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1009\n0\nENDSEC\n", `0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nLAYER\n70\n${layers.length}\n`];
    for (const [name, color] of layers) out.push(`0\nLAYER\n2\n${name}\n70\n0\n62\n${color}\n6\nCONTINUOUS\n`);
    out.push("0\nENDTAB\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n");
    const line = (a, b, layer) => out.push(`0\nLINE\n8\n${layer}\n10\n${f(a[0])}\n20\n${f(a[1])}\n30\n0.0\n11\n${f(b[0])}\n21\n${f(b[1])}\n31\n0.0\n`);
    for (const w of d.walls) {
      const { solid, opens } = parts(w), half = w.t / 2;
      for (const [a, b] of solid) {
        line(at(w, a, half), at(w, b, half), "A-WALL"); line(at(w, a, -half), at(w, b, -half), "A-WALL");
        line(at(w, a, half), at(w, a, -half), "A-WALL"); line(at(w, b, half), at(w, b, -half), "A-WALL");
      }
      for (const o of opens) {
        const a = o.at - o.width / 2, b = o.at + o.width / 2;
        if (o.kind === "window") { for (const off of [-half, 0, half]) line(at(w, a, off), at(w, b, off), "A-GLAZ"); continue; }
        const s = doorShape(w, o); line(s.hinge, s.tip, "A-DOOR");
        // An arc runs anticlockwise from its start angle to its end angle, in degrees.
        const deg = v => ((v * 180 / Math.PI) % 360 + 360) % 360, a0 = deg(s.start), a1 = deg(s.start + s.side * Math.PI / 2);
        out.push(`0\nARC\n8\nA-DOOR\n10\n${f(s.hinge[0])}\n20\n${f(s.hinge[1])}\n30\n0.0\n40\n${f(o.width)}\n50\n${(s.side > 0 ? a0 : a1).toFixed(2)}\n51\n${(s.side > 0 ? a1 : a0).toFixed(2)}\n`);
      }
    }
    for (const l of d.labels) out.push(`0\nTEXT\n8\nA-AREA-IDEN\n10\n${f(l.p[0])}\n20\n${f(l.p[1])}\n30\n0.0\n40\n150.0\n1\n${l.text.toUpperCase().replace(/[\r\n]/g, " ")}\n`);
    out.push("0\nENDSEC\n0\nEOF\n");
    return out.join("");
  }

  return { setup, open, load, setTool, tool: () => tool, caption, count, move, click, paint, preview, image, dxf, data: () => d };
})();
