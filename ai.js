// "Generate with Claude": sends the ground-floor x-ray of the open scan to Claude and loads the
// floor plan it returns into the drawing tools (draft.js), where it can be corrected by hand.
//
// Where the request goes:
//  - Test mode (now): straight from this browser to the Claude API with the person's own API key.
//    The key is typed by them, kept only in this browser if they ask, and sent nowhere else.
//  - Live: set window.SURWAY_AI_PROXY to the address of your own server that holds the key and
//    forwards requests to the Claude API. Then nobody is asked for a key.
"use strict";
const SurwayAI = (() => {
  const KEY = "surwayplan.claudeKey", MODEL = "claude-opus-5-5", MAX_SIDE = 1568;
  const $ = id => document.getElementById(id);
  let sdk = null;

  // The official Anthropic SDK, bundled for the browser, fetched only when it is first needed.
  function loadSdk() {
    if (!sdk) sdk = new Promise((ok, fail) => {
      const s = document.createElement("script"); s.src = "vendor/anthropic-sdk.js";
      s.onload = () => ok(window.AnthropicSDK.default); s.onerror = () => { sdk = null; fail(new Error("The Claude library could not be loaded. Check your connection.")); };
      document.head.append(s);
    });
    return sdk;
  }

  // What Claude must send back. Positions are pixels in the picture it was shown.
  const point = { type: "number" };
  const SCHEMA = {
    type: "object", additionalProperties: false, required: ["walls", "doors", "windows", "rooms", "notes"],
    properties: {
      walls: { type: "array", items: { type: "object", additionalProperties: false, required: ["x1", "y1", "x2", "y2", "thickness_mm"],
        properties: { x1: point, y1: point, x2: point, y2: point, thickness_mm: { type: "integer", enum: [100, 150, 300] } } } },
      doors: { type: "array", items: { type: "object", additionalProperties: false, required: ["x", "y", "width_mm"], properties: { x: point, y: point, width_mm: { type: "integer" } } } },
      windows: { type: "array", items: { type: "object", additionalProperties: false, required: ["x", "y", "width_mm"], properties: { x: point, y: point, width_mm: { type: "integer" } } } },
      rooms: { type: "array", items: { type: "object", additionalProperties: false, required: ["name", "x", "y"], properties: { name: { type: "string" }, x: point, y: point } } },
      notes: { type: "string" }
    }
  };

  const SYSTEM = `You are a measured-building surveyor drawing an existing floor plan from a LiDAR scan.

You are shown a top-down "x-ray" of one storey: white marks on black are scan points between floor and ceiling, so walls show as bright straight lines and furniture as fainter patches. The scan has already been turned so the main walls run horizontally and vertically in the picture. Your drawing will be loaded into a CAD-style editor on top of this same picture, where a surveyor checks and corrects it, so it has to sit on the walls in the picture.

Draw the plan a surveyor would draw:
- Walls: one straight segment along the centre line of each wall, from corner to corner. Run a wall straight through its door and window openings; openings are given separately. Most walls are exactly horizontal or vertical: give those identical y (or x) at both ends. Walls that meet share the same corner coordinates. External walls are usually 300 mm thick, internal walls 100 mm (150 mm if clearly thicker).
- Doors: the centre of each door opening, on a wall you drew. A gap in an internal wall of roughly 700 to 900 mm is a door.
- Windows: the centre of each window, on an external wall you drew. Glass lets the laser through, so a window often shows as a gap or a much fainter stretch in an external wall, sometimes with points scattered outside it.
- Rooms: a name and a point near the middle of each enclosed room. Name a room only as far as the picture supports it (a bath, a bed or kitchen units are sometimes visible); otherwise use "Room".
- Leave out furniture, noise, reflections and anything outside the building.

Where the scan is thin or missing, draw what the surrounding walls imply and say so in the notes. The notes are one or two short sentences for the surveyor about what to check on site.

All positions are pixel coordinates in the picture: x to the right from the left edge, y down from the top edge.`;

  // The ground-floor x-ray as a PNG no larger than Claude reads at full detail.
  function picture() {
    // Small scans are enlarged so thin walls are easier to see; big ones are reduced to fit.
    const k = Math.min(2.5, MAX_SIDE / Math.max(plan.w, plan.h));
    const c = document.createElement("canvas"); c.width = Math.round(plan.w * k); c.height = Math.round(plan.h * k);
    const g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(bitmap("xray"), 0, 0, c.width, c.height);
    return { data: c.toDataURL("image/png").split(",")[1], w: c.width, h: c.height, perPixel: plan.res / k };
  }

  async function ask(apiKey, onProgress) {
    const Anthropic = await loadSdk(), proxy = window.SURWAY_AI_PROXY;
    // In a browser the key is visible to the person using the page, which is fine here: it is their own.
    const client = new Anthropic({ apiKey: proxy ? "proxy" : apiKey, baseURL: proxy || undefined, dangerouslyAllowBrowser: true, maxRetries: 1 });
    const pic = picture(), px = m => Math.round(m / pic.perPixel);
    const toPixel = p => [px(p[0] - plan.ox), pic.h - px(p[1] - plan.oy)];
    // Wall faces the tracing engine already found, as a starting hint.
    const hints = plan.segments.slice(0, 400).map(s => [...toPixel(s.a), ...toPixel(s.b)]);
    const facts = `Picture: ${pic.w} x ${pic.h} pixels. Scale: 1 pixel = ${(pic.perPixel * 1000).toFixed(1)} mm, so 1 metre = ${(1 / pic.perPixel).toFixed(1)} pixels.`
      + (plan.ceiling ? ` Ceiling height: ${plan.ceiling.toFixed(2)} m.` : "")
      + `\n\nAn automatic tracer found these straight wall faces (each is [x1, y1, x2, y2] in pixels). They are faces, not centre lines, so a wall usually appears as two parallel faces; some are furniture, and some walls are missing. Use them to place your walls precisely, and trust the picture where they disagree:\n${JSON.stringify(hints)}`
      + `\n\nDraw the floor plan for this storey.`;
    const stream = client.beta.messages.stream({
      model: MODEL, max_tokens: 32000,
      betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
      system: SYSTEM,
      output_config: { effort: "high", format: { type: "json_schema", schema: SCHEMA } },
      messages: [{ role: "user", content: [
        { type: "image", source: { type: "base64", media_type: "image/png", data: pic.data } },
        { type: "text", text: facts }
      ] }]
    });
    let chars = 0;
    stream.on("text", t => { chars += t.length; onProgress("Claude is drawing… " + chars.toLocaleString() + " characters so far"); });
    const message = await stream.finalMessage();
    if (message.stop_reason === "refusal") throw new Error("Claude declined to draw this scan.");
    if (message.stop_reason === "max_tokens") throw new Error("The plan was too long to finish. Crop the scan to one building and try again.");
    const text = message.content.filter(b => b.type === "text").map(b => b.text).join("");
    let out; try { out = JSON.parse(text); } catch (e) { throw new Error("Claude's answer could not be read. Try again."); }
    // Back to plan metres.
    const m = (x, y) => [plan.ox + x * pic.perPixel, plan.oy + (pic.h - y) * pic.perPixel];
    return {
      walls: (out.walls || []).map(w => ({ a: m(w.x1, w.y1), b: m(w.x2, w.y2), t: w.thickness_mm / 1000 })),
      doors: (out.doors || []).map(d => ({ p: m(d.x, d.y), width: d.width_mm / 1000 })),
      windows: (out.windows || []).map(d => ({ p: m(d.x, d.y), width: d.width_mm / 1000 })),
      rooms: (out.rooms || []).map(r => ({ p: m(r.x, r.y), text: r.name })),
      notes: out.notes || "", usage: message.usage
    };
  }

  function explain(error, Anthropic) {
    if (Anthropic && error instanceof Anthropic.AuthenticationError) return "That API key was not accepted. Check it in the Claude Console and try again.";
    if (Anthropic && error instanceof Anthropic.PermissionDeniedError) return "That API key is not allowed to use this model.";
    if (Anthropic && error instanceof Anthropic.RateLimitError) return "Claude is busy or your account has reached its limit. Wait a minute and try again.";
    if (Anthropic && error instanceof Anthropic.BadRequestError) return "Claude could not accept the request: " + error.message;
    if (Anthropic && error instanceof Anthropic.APIConnectionError) return "Claude could not be reached. Check your connection and try again.";
    if (Anthropic && error instanceof Anthropic.APIError) return "Claude returned an error (" + error.status + "). Try again in a moment.";
    return error.message || "The plan could not be generated.";
  }

  function setup() {
    const box = $("aiBox"), msg = $("aiMsg"), go = $("aiGo");
    $("aiOpen").onclick = () => {
      if (!plan) return;
      const kept = localStorage.getItem(KEY) || "";
      $("aiKey").value = kept; $("aiKeep").checked = !!kept; $("aiKeyRow").hidden = !!window.SURWAY_AI_PROXY;
      msg.textContent = ""; msg.className = "msg"; go.disabled = false;
      box.showModal();
    };
    $("aiCancel").onclick = () => box.close();
    $("aiForget").onclick = () => { localStorage.removeItem(KEY); $("aiKey").value = ""; $("aiKeep").checked = false; msg.textContent = "The key has been removed from this browser."; msg.className = "msg good"; };
    $("aiForm").onsubmit = async e => {
      e.preventDefault();
      const key = $("aiKey").value.trim();
      if (!window.SURWAY_AI_PROXY && !key) { msg.textContent = "Paste your Claude API key first."; msg.className = "msg bad"; return; }
      if (Draft.count() && !confirm("Replace what you have drawn with Claude's plan? You can undo it afterwards.")) return;
      if ($("aiKeep").checked) localStorage.setItem(KEY, key); else localStorage.removeItem(KEY);
      go.disabled = true; msg.className = "msg"; msg.textContent = "Sending the x-ray to Claude…";
      let Anthropic = null;
      try {
        Anthropic = await loadSdk();
        const result = await ask(key, t => { msg.textContent = t; });
        const made = Draft.load(result);
        box.close();
        const n = (count, word) => count + " " + word + (count === 1 ? "" : "s");
        setStatus("Claude drew " + n(made.walls, "wall") + ", " + n(made.doors, "door") + ", " + n(made.windows, "window") + " and " + n(made.rooms, "room name") + ". " + result.notes + " Check it against the x-ray and correct it with the Draw tools.");
      } catch (error) {
        msg.textContent = explain(error, Anthropic); msg.className = "msg bad"; go.disabled = false;
      }
    };
  }

  return { setup, ask, SCHEMA };
})();
