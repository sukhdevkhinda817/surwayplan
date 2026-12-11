// SurwayPlan scan-to-plan engine. Runs entirely in the browser: the scan never leaves the computer.
// Same method as the iPhone app: find floor and ceiling, square the cloud to its main walls,
// build an x-ray plan, height slices and a solid-wall mask, then trace wall faces and openings.
"use strict";

const SurwayEngine = (() => {

  // ---------- Reading files ----------

  const PLY_SIZES = { char: 1, int8: 1, uchar: 1, uint8: 1, short: 2, int16: 2, ushort: 2, uint16: 2,
                      int: 4, int32: 4, uint: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8 };

  function parsePLY(buffer) {
    const bytes = new Uint8Array(buffer);
    const head = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(bytes.length, 65536)));
    const end = head.indexOf("end_header");
    if (end < 0) throw new Error("This PLY file has no header.");
    const dataStart = head.indexOf("\n", end) + 1;
    const lines = head.slice(0, end).split(/\r?\n/);
    let format = "", count = 0, inVertex = false, stride = 0;
    const props = [];
    for (const line of lines) {
      const t = line.trim().split(/\s+/);
      if (t[0] === "format") format = t[1];
      else if (t[0] === "element") { inVertex = t[1] === "vertex"; if (inVertex) count = parseInt(t[2], 10); }
      else if (t[0] === "property" && inVertex) {
        if (t[1] === "list") throw new Error("This PLY layout is not supported.");
        props.push({ name: t[2], type: t[1], offset: stride });
        stride += PLY_SIZES[t[1]] || 0;
      }
    }
    const px = props.find(p => p.name === "x"), py = props.find(p => p.name === "y"), pz = props.find(p => p.name === "z");
    if (!px || !py || !pz || !count) throw new Error("This PLY file has no x, y, z points.");

    const pr = props.find(p => p.name === "red" || p.name === "r"), pg = props.find(p => p.name === "green" || p.name === "g"), pb = props.find(p => p.name === "blue" || p.name === "b");
    const coloured = pr && pg && pb && PLY_SIZES[pr.type] === 1;
    if (format === "ascii") {
      const text = new TextDecoder("latin1").decode(bytes.subarray(dataStart));
      return parseText(text, props.indexOf(px), props.indexOf(py), props.indexOf(pz), count, coloured ? props.indexOf(pr) : -1);
    }
    const little = format === "binary_little_endian";
    count = Math.min(count, Math.floor((bytes.length - dataStart) / stride));
    const view = new DataView(buffer, dataStart);
    const x = new Float32Array(count), y = new Float32Array(count), z = new Float32Array(count);
    const read = p => (p.type === "double" || p.type === "float64")
      ? (o => view.getFloat64(o + p.offset, little)) : (o => view.getFloat32(o + p.offset, little));
    const rx = read(px), ry = read(py), rz = read(pz);
    for (let i = 0, o = 0; i < count; i++, o += stride) { x[i] = rx(o); y[i] = ry(o); z[i] = rz(o); }
    let rgb = null;
    if (coloured) {
      rgb = new Uint8Array(count * 3);
      for (let i = 0, o = dataStart; i < count; i++, o += stride) { rgb[i * 3] = bytes[o + pr.offset]; rgb[i * 3 + 1] = bytes[o + pg.offset]; rgb[i * 3 + 2] = bytes[o + pb.offset]; }
    }
    // A "3D model" file exported by SurwayPlan (app or web tool) is a viewer model: its points are
    // stored turned for the 3D viewer and its colour is in f_dc_0..2. Turn it back into an
    // ordinary Z-up scan so it can be made into a plan like any other point cloud.
    const d0 = props.find(p => p.name === "f_dc_0"), d1 = props.find(p => p.name === "f_dc_1"), d2 = props.find(p => p.name === "f_dc_2");
    if (d0 && d1 && d2) {
      rgb = new Uint8Array(count * 3);
      const C0 = 0.28209479177387814, r0 = read(d0), r1 = read(d1), r2 = read(d2);
      for (let i = 0, o = 0; i < count; i++, o += stride) {
        const sx = x[i], sy = y[i], sz = z[i];
        x[i] = -sx; y[i] = -sz; z[i] = -sy;
        rgb[i * 3] = Math.max(0, Math.min(255, (r0(o) * C0 + 0.5) * 255));
        rgb[i * 3 + 1] = Math.max(0, Math.min(255, (r1(o) * C0 + 0.5) * 255));
        rgb[i * 3 + 2] = Math.max(0, Math.min(255, (r2(o) * C0 + 0.5) * 255));
      }
      return { x, y, z, n: count, rgb, coloured: true, viewerModel: true };
    }
    return { x, y, z, n: count, rgb };
  }

  // ic: column of the red value, -1 for none, undefined to guess (x y z r g b, or x y z intensity r g b).
  function parseText(text, ix = 0, iy = 1, iz = 2, limit = Infinity, ic) {
    const xs = [], ys = [], zs = [], cs = [];
    let start = 0;
    const need = Math.max(ix, iy, iz);
    while (start < text.length && xs.length < limit) {
      let stop = text.indexOf("\n", start);
      if (stop < 0) stop = text.length;
      const t = text.slice(start, stop).trim().split(/[\s,;]+/);
      start = stop + 1;
      if (t.length <= need) continue;
      const a = parseFloat(t[ix]), b = parseFloat(t[iy]), c = parseFloat(t[iz]);
      if (Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c)) {
        xs.push(a); ys.push(b); zs.push(c);
        const col = ic !== undefined ? ic : (t.length >= 7 ? 4 : t.length === 6 ? 3 : -1);
        if (col >= 0 && t.length >= col + 3) cs.push(+t[col] | 0, +t[col + 1] | 0, +t[col + 2] | 0); else cs.push(170, 170, 170);
      }
    }
    return { x: Float32Array.from(xs), y: Float32Array.from(ys), z: Float32Array.from(zs), n: xs.length, rgb: Uint8Array.from(cs) };
  }

  // ---------- E57 and PCD ----------

  // The most points kept from one file. Bigger scans are thinned evenly so the browser copes.
  const MAX_POINTS = 12000000;

  // Reads count bits from a byte array starting at a bit position (little-endian packing).
  function bitsAt(buf, bitPos, count) {
    let value = 0, got = 0, i = bitPos >>> 3, shift = bitPos & 7;
    while (got < count) {
      const take = Math.min(8 - shift, count - got);
      value += ((buf[i] >>> shift) & ((1 << take) - 1)) * Math.pow(2, got);
      got += take; shift = 0; i++;
    }
    return value;
  }

  function parseE57(buffer) {
    const bytes = new Uint8Array(buffer), view = new DataView(buffer);
    if (bytes.length < 48 || new TextDecoder("latin1").decode(bytes.subarray(0, 8)) !== "ASTM-E57") throw new Error("This is not an E57 file.");
    const u64 = o => Number(view.getBigUint64(o, true));
    const xmlPhysical = u64(24), xmlLength = u64(32), page = u64(40), payload = page - 4;
    // Every page ends with a 4-byte checksum. "Logical" positions count the bytes without them.
    const toLogical = p => Math.floor(p / page) * payload + (p % page);
    const toPhysical = l => Math.floor(l / payload) * page + (l % payload);
    const read = (logical, length) => {
      const out = new Uint8Array(length);
      let got = 0, p = toPhysical(logical);
      while (got < length) {
        const take = Math.min(payload - (p % page), length - got);
        if (p + take > bytes.length) throw new Error("This E57 file is cut short.");
        out.set(bytes.subarray(p, p + take), got);
        got += take; p += take;
        if (p % page === payload) p += 4;
      }
      return out;
    };

    const xml = new TextDecoder("utf-8").decode(read(toLogical(xmlPhysical), xmlLength));
    const from = xml.indexOf("<data3D"), to = xml.indexOf("</data3D>");
    if (from < 0) throw new Error("This E57 file has no scans in it.");
    const number = (block, tag) => { const m = new RegExp("<" + tag + "\\b[^>]*?(?:/>|>([^<]*)</" + tag + ">)").exec(block || ""); return m && m[1] ? parseFloat(m[1]) : 0; };
    const inner = (block, tag) => { const m = new RegExp("<" + tag + "\\b[^>]*>([\\s\\S]*?)</" + tag + ">").exec(block || ""); return m ? m[1] : ""; };
    const attr = (text, name) => { const m = new RegExp("\\b" + name + '="([^"]*)"').exec(text); return m ? m[1] : null; };

    const scans = [];
    for (const chunk of xml.slice(from, to < 0 ? xml.length : to).split(/<vectorChild\b/).slice(1)) {
      const head = /<points\b([^>]*)>/.exec(chunk);
      if (!head || attr(head[1], "type") !== "CompressedVector") continue;
      const fields = [], proto = inner(chunk.slice(head.index), "prototype");
      const each = /<(\w+)\s+type="(Float|Integer|ScaledInteger)"([^>]*?)\/?>/g;
      let m;
      while ((m = each.exec(proto))) {
        const kind = m[2], a = m[3];
        const min = parseFloat(attr(a, "minimum") ?? "0"), max = parseFloat(attr(a, "maximum") ?? "0");
        const f = { name: m[1], kind, min, max };
        if (kind === "Float") f.size = attr(a, "precision") === "single" ? 4 : 8;
        else {
          // Whole numbers are packed into just enough bits to hold the range.
          const lo = BigInt(attr(a, "minimum") ?? "0"), hi = BigInt(attr(a, "maximum") ?? "0");
          f.bits = hi > lo ? (hi - lo).toString(2).length : 0;
          f.scale = kind === "ScaledInteger" ? parseFloat(attr(a, "scale") ?? "1") : 1;
          f.offset = kind === "ScaledInteger" ? parseFloat(attr(a, "offset") ?? "0") : 0;
        }
        fields.push(f);
      }
      const pose = inner(chunk.slice(0, head.index), "pose"), rot = inner(pose, "rotation"), tr = inner(pose, "translation");
      scans.push({ offset: +attr(head[1], "fileOffset"), count: +attr(head[1], "recordCount"), fields,
                   q: pose ? [number(rot, "w") || (rot ? 0 : 1), number(rot, "x"), number(rot, "y"), number(rot, "z")] : [1, 0, 0, 0],
                   t: [number(tr, "x"), number(tr, "y"), number(tr, "z")] });
    }
    const total = scans.reduce((s, c) => s + c.count, 0);
    if (!total) throw new Error("This E57 file has no points in it.");
    const step = Math.max(1, Math.ceil(total / MAX_POINTS));

    const X = new Float32Array(Math.ceil(total / step) + scans.length), Y = new Float32Array(X.length), Z = new Float32Array(X.length);
    const RGB = new Uint8Array(X.length * 3);
    let n = 0, origin = null, coloured = false;

    for (const scan of scans) {
      const want = {}, kept = Math.ceil(scan.count / step);
      const use = ["cartesianX", "cartesianY", "cartesianZ", "sphericalRange", "sphericalAzimuth", "sphericalElevation",
                   "colorRed", "colorGreen", "colorBlue", "intensity", "cartesianInvalidState", "sphericalInvalidState"];
      scan.fields.forEach(f => {
        f.done = 0; f.rest = new Uint8Array(0); f.bitPos = 0;
        if (use.includes(f.name)) { f.out = f.name.startsWith("color") || f.name.endsWith("State") ? new Uint16Array(kept) : new Float64Array(kept); want[f.name] = f; }
      });
      // One stream of bytes per field; values carry on from one packet to the next.
      const feed = (f, chunk) => {
        let buf = chunk;
        if (f.rest.length) { buf = new Uint8Array(f.rest.length + chunk.length); buf.set(f.rest); buf.set(chunk, f.rest.length); }
        let used = 0;
        if (f.kind === "Float") {
          const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength), size = f.size;
          const count = Math.min(Math.floor(buf.length / size), scan.count - f.done);
          if (f.out) for (let i = 0; i < count; i++) { const r = f.done + i; if (r % step === 0) f.out[r / step] = size === 8 ? dv.getFloat64(i * 8, true) : dv.getFloat32(i * 4, true); }
          f.done += count; used = count * size;
        } else if (f.bits === 0) {
          f.done = scan.count; used = buf.length;
        } else {
          const count = Math.min(Math.floor((buf.length * 8 - f.bitPos) / f.bits), scan.count - f.done);
          if (f.out) for (let i = 0; i < count; i++) { const r = f.done + i; if (r % step === 0) f.out[r / step] = (f.min + bitsAt(buf, f.bitPos + i * f.bits, f.bits)) * f.scale + f.offset; }
          f.done += count;
          const endBit = f.bitPos + count * f.bits;
          used = endBit >>> 3; f.bitPos = endBit & 7;
        }
        f.rest = buf.slice(used);
      };
      if (f0(scan)) {
        const start = toLogical(scan.offset), headBytes = read(start, 32), hv = new DataView(headBytes.buffer);
        if (headBytes[0] !== 1) throw new Error("This E57 file's point data could not be found.");
        const sectionEnd = start + Number(hv.getBigUint64(8, true));
        let at = toLogical(Number(hv.getBigUint64(16, true)));
        const pending = () => scan.fields.some(f => f.out && f.done < scan.count);
        while (at < sectionEnd && pending()) {
          const ph = read(at, 6), length = (ph[2] | (ph[3] << 8)) + 1;
          if (ph[0] === 1) {
            const streams = ph[4] | (ph[5] << 8), body = read(at + 6, length - 6);
            let data = streams * 2;
            for (let s = 0; s < streams; s++) {
              const len = body[s * 2] | (body[s * 2 + 1] << 8);
              if (scan.fields[s]) feed(scan.fields[s], body.subarray(data, data + len));
              data += len;
            }
          }
          at += length;
        }
      }
      // Turn each kept record into a point in the file's shared coordinates.
      const cx = want.cartesianX, cy = want.cartesianY, cz = want.cartesianZ;
      const sr = want.sphericalRange, sa = want.sphericalAzimuth, se = want.sphericalElevation;
      if (!(cx && cy && cz) && !(sr && sa && se)) continue;
      const bad = cx ? want.cartesianInvalidState : want.sphericalInvalidState;
      const [qw, qx, qy, qz] = scan.q, [tx, ty, tz] = scan.t;
      const r00 = 1 - 2 * (qy * qy + qz * qz), r01 = 2 * (qx * qy - qz * qw), r02 = 2 * (qx * qz + qy * qw);
      const r10 = 2 * (qx * qy + qz * qw), r11 = 1 - 2 * (qx * qx + qz * qz), r12 = 2 * (qy * qz - qx * qw);
      const r20 = 2 * (qx * qz - qy * qw), r21 = 2 * (qy * qz + qx * qw), r22 = 1 - 2 * (qx * qx + qy * qy);
      const cr = want.colorRed, cg = want.colorGreen, cb = want.colorBlue, it = want.intensity;
      const hasColour = cr && cg && cb, cScale = hasColour && cr.max > 255 ? 255 / cr.max : 1;
      const iSpan = it && it.max > it.min ? it.max - it.min : 1;
      if (hasColour) coloured = true;
      const have = Math.ceil(Math.min(...(cx ? [cx, cy, cz] : [sr, sa, se]).map(f => f.done)) / step);
      for (let i = 0; i < have; i++) {
        if (bad && bad.out[i]) continue;
        let px, py, pz;
        if (cx) { px = cx.out[i]; py = cy.out[i]; pz = cz.out[i]; }
        else { const r = sr.out[i], ce = Math.cos(se.out[i]); px = r * ce * Math.cos(sa.out[i]); py = r * ce * Math.sin(sa.out[i]); pz = r * Math.sin(se.out[i]); }
        if (!Number.isFinite(px + py + pz)) continue;
        const wx = r00 * px + r01 * py + r02 * pz + tx, wy = r10 * px + r11 * py + r12 * pz + ty, wz = r20 * px + r21 * py + r22 * pz + tz;
        // Survey grid coordinates are huge; measuring from the first point keeps the detail.
        if (!origin) origin = [Math.round(wx), Math.round(wy), Math.round(wz)];
        X[n] = wx - origin[0]; Y[n] = wy - origin[1]; Z[n] = wz - origin[2];
        if (hasColour) { RGB[n * 3] = cr.out[i] * cScale; RGB[n * 3 + 1] = cg.out[i] * cScale; RGB[n * 3 + 2] = cb.out[i] * cScale; }
        else { const g = it ? Math.max(0, Math.min(255, 40 + 215 * (it.out[i] - it.min) / iSpan)) : 170; RGB[n * 3] = RGB[n * 3 + 1] = RGB[n * 3 + 2] = g; }
        n++;
      }
    }
    if (!n) throw new Error("No points could be read from this E57 file.");
    return { x: X.subarray(0, n), y: Y.subarray(0, n), z: Z.subarray(0, n), n, rgb: RGB.subarray(0, n * 3), coloured, total, origin };
    function f0(scan) { return scan.count > 0 && scan.offset > 0; }
  }

  // LZF, the compression PCD files use.
  function unLZF(input, outLength) {
    const out = new Uint8Array(outLength);
    let ip = 0, op = 0;
    while (ip < input.length && op < outLength) {
      const ctrl = input[ip++];
      if (ctrl < 32) { const len = ctrl + 1; out.set(input.subarray(ip, ip + len), op); ip += len; op += len; }
      else {
        let len = ctrl >> 5, ref = op - ((ctrl & 31) << 8) - 1;
        if (len === 7) len += input[ip++];
        ref -= input[ip++]; len += 2;
        if (ref < 0) throw new Error("This PCD file is damaged.");
        for (let i = 0; i < len; i++) out[op++] = out[ref++];
      }
    }
    return out;
  }

  function parsePCD(buffer) {
    const bytes = new Uint8Array(buffer);
    const headText = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(bytes.length, 8192)));
    const dataLine = /^DATA\s+(\S+)[^\n]*\n/m.exec(headText);
    if (!dataLine) throw new Error("This PCD file has no header.");
    const start = dataLine.index + dataLine[0].length, mode = dataLine[1].toLowerCase();
    const row = key => { const m = new RegExp("^" + key + "\\s+(.*)$", "m").exec(headText.slice(0, dataLine.index)); return m ? m[1].trim().split(/\s+/) : []; };
    const names = row("FIELDS"), sizes = row("SIZE").map(Number), types = row("TYPE"), counts = row("COUNT").map(Number);
    const points = +(row("POINTS")[0] || 0) || (+(row("WIDTH")[0] || 0)) * (+(row("HEIGHT")[0] || 1));
    const fields = [];
    let stride = 0, column = 0;
    names.forEach((name, i) => {
      const size = sizes[i] || 4, count = counts[i] || 1;
      fields.push({ name: name.toLowerCase(), size, type: types[i] || "F", offset: stride, column });
      stride += size * count; column += count;
    });
    const fx = fields.find(f => f.name === "x"), fy = fields.find(f => f.name === "y"), fz = fields.find(f => f.name === "z");
    if (!fx || !fy || !fz || !points) throw new Error("This PCD file has no x, y, z points.");
    const fc = fields.find(f => f.name === "rgb" || f.name === "rgba"), fi = fields.find(f => f.name === "intensity");

    if (mode === "ascii") {
      const cloud = parseText(new TextDecoder("latin1").decode(bytes.subarray(start)), fx.column, fy.column, fz.column, points, -1);
      return cloud;
    }
    const step = Math.max(1, Math.ceil(points / MAX_POINTS)), keep = Math.ceil(points / step);
    const X = new Float32Array(keep), Y = new Float32Array(keep), Z = new Float32Array(keep), RGB = new Uint8Array(keep * 3);
    let data, view, at;
    if (mode === "binary_compressed") {
      const sizesView = new DataView(buffer, start, 8), packed = sizesView.getUint32(0, true), full = sizesView.getUint32(4, true);
      data = unLZF(bytes.subarray(start + 8, start + 8 + packed), full);
      view = new DataView(data.buffer);
      // Compressed files hold all the x values, then all the y values, and so on.
      at = (f, i) => f.offset * points + i * f.size;
    } else if (mode === "binary") {
      view = new DataView(buffer, start);
      at = (f, i) => i * stride + f.offset;
      if (points * stride > bytes.length - start) throw new Error("This PCD file is cut short.");
    } else throw new Error("This kind of PCD file is not supported.");
    const num = (f, o) => f.type === "F" ? (f.size === 8 ? view.getFloat64(o, true) : view.getFloat32(o, true))
      : f.size === 1 ? view.getUint8(o) : f.size === 2 ? (f.type === "I" ? view.getInt16(o, true) : view.getUint16(o, true))
      : (f.type === "I" ? view.getInt32(o, true) : view.getUint32(o, true));
    let iMin = Infinity, iMax = -Infinity;
    if (fi && !fc) for (let i = 0; i < points; i += step * 16) { const v = num(fi, at(fi, i)); if (v < iMin) iMin = v; if (v > iMax) iMax = v; }
    const iSpan = iMax > iMin ? iMax - iMin : 1;
    let n = 0, origin = null;
    for (let i = 0; i < points; i += step) {
      const px = num(fx, at(fx, i)), py = num(fy, at(fy, i)), pz = num(fz, at(fz, i));
      if (!Number.isFinite(px + py + pz)) continue;
      if (!origin) origin = Math.max(Math.abs(px), Math.abs(py)) > 10000 ? [Math.round(px), Math.round(py), Math.round(pz)] : [0, 0, 0];
      X[n] = px - origin[0]; Y[n] = py - origin[1]; Z[n] = pz - origin[2];
      if (fc) { const c = view.getUint32(at(fc, i), true); RGB[n * 3] = (c >>> 16) & 255; RGB[n * 3 + 1] = (c >>> 8) & 255; RGB[n * 3 + 2] = c & 255; }
      else { const g = fi ? Math.max(0, Math.min(255, 40 + 215 * (num(fi, at(fi, i)) - iMin) / iSpan)) : 170; RGB[n * 3] = RGB[n * 3 + 1] = RGB[n * 3 + 2] = g; }
      n++;
    }
    if (!n) throw new Error("No points could be read from this PCD file.");
    return { x: X.subarray(0, n), y: Y.subarray(0, n), z: Z.subarray(0, n), n, rgb: RGB.subarray(0, n * 3), coloured: !!fc, total: points, origin };
  }

  function parse(buffer, fileName) {
    const name = (fileName || "").toLowerCase();
    if (name.endsWith(".ply")) return parsePLY(buffer);
    if (/\.(pts|xyz|txt|csv|asc)$/.test(name)) return parseText(new TextDecoder("latin1").decode(buffer));
    if (name.endsWith(".e57")) return parseE57(buffer);
    if (name.endsWith(".pcd")) return parsePCD(buffer);
    throw new Error("Use an E57, PCD, PLY, PTS or XYZ point cloud.");
  }

  // ---------- A made-up flat for the demo ----------

  function sample() {
    const xs = [], ys = [], zs = [], cs = [];
    let colour = [226, 216, 200];
    const ang = 23 * Math.PI / 180, ca = Math.cos(ang), sa = Math.sin(ang);
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
    const put = (x, y, z) => { x += rnd() * 0.012; y += rnd() * 0.012; z += rnd() * 0.012;
      xs.push(x * ca - y * sa + 3); ys.push(x * sa + y * ca - 1.5); zs.push(z - 0.7);
      const shade = 0.92 + rnd() * 0.16; cs.push(colour[0] * shade, colour[1] * shade, colour[2] * shade); };
    // wall from (x1,y1) to (x2,y2); gaps: [from, to, kind] along the wall, kind "door" or "window"
    const wall = (x1, y1, x2, y2, gaps = []) => {
      const len = Math.hypot(x2 - x1, y2 - y1), n = Math.round(len / 0.02);
      for (let i = 0; i <= n; i++) {
        const d = i / n * len, x = x1 + (x2 - x1) * i / n, y = y1 + (y2 - y1) * i / n;
        const gap = gaps.find(g => d > g[0] && d < g[1]);
        for (let z = 0; z <= 2.4; z += 0.025) {
          if (gap && gap[2] === "door" && z < 2.0) continue;
          if (gap && gap[2] === "window" && z > 0.9 && z < 2.1) continue;
          put(x, y, z);
        }
      }
    };
    wall(0, 0, 9, 0, [[1.2, 2.6, "window"], [5.6, 7.0, "window"]]);
    wall(9, 0, 9, 6, [[3.6, 4.8, "window"]]);
    wall(9, 6, 0, 6, [[2.0, 3.2, "window"], [6.2, 7.1, "door"]]);
    wall(0, 6, 0, 0, [[1.4, 3.0, "window"]]);
    wall(0, 3.3, 5.2, 3.3, [[3.9, 4.75, "door"]]);
    wall(0, 3.4, 5.2, 3.4, [[3.9, 4.75, "door"]]);
    wall(5.2, 0, 5.2, 3.4, [[1.3, 2.15, "door"]]);
    wall(5.3, 0, 5.3, 3.4, [[1.3, 2.15, "door"]]);
    wall(6.6, 3.4, 6.6, 6, [[0.5, 1.3, "door"]]);
    wall(6.7, 3.4, 6.7, 6, [[0.5, 1.3, "door"]]);
    wall(5.2, 3.4, 9, 3.4, [[0.3, 1.15, "door"]]);
    wall(5.2, 3.3, 9, 3.3, [[0.3, 1.15, "door"]]);
    for (let x = 0.02; x < 9; x += 0.04) for (let y = 0.02; y < 6; y += 0.04) { colour = [156, 118, 84]; put(x, y, 0); colour = [244, 244, 240]; put(x, y, 2.4); }
    colour = [70, 96, 150];
    // a sofa and a table, so the slices show furniture
    for (let x = 0.6; x < 2.6; x += 0.03) for (let y = 4.9; y < 5.8; y += 0.03) put(x, y, 0.45);
    colour = [120, 82, 52];
    for (let x = 6.4; x < 7.8; x += 0.03) for (let y = 1.2; y < 2.0; y += 0.03) put(x, y, 0.75);
    return { x: Float32Array.from(xs), y: Float32Array.from(ys), z: Float32Array.from(zs), n: xs.length, rgb: Uint8ClampedArray.from(cs) };
  }

  // ---------- 3D model for the SuperSplat viewer ----------

  // Writes the cloud as a Gaussian-splat PLY: every scan point becomes one small round splat
  // in its own colour. Up to maxPoints are kept; fewer points get larger splats to stay solid.
  function splatPLY(cloud, options = {}) {
    const maxPoints = options.maxPoints || 800000;
    const step = Math.max(1, Math.ceil(cloud.n / maxPoints));
    const count = Math.floor((cloud.n + step - 1) / step);
    const names = ["x", "y", "z", "nx", "ny", "nz", "f_dc_0", "f_dc_1", "f_dc_2", "opacity", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"];
    const header = new TextEncoder().encode("ply\nformat binary_little_endian 1.0\ncomment SurwayPlan scan as splats\nelement vertex " + count + "\n" + names.map(p => "property float " + p).join("\n") + "\nend_header\n");
    const out = new ArrayBuffer(header.length + count * names.length * 4);
    new Uint8Array(out).set(header);
    const f = new Float32Array(count * names.length);
    const C0 = 0.28209479177387814, size = Math.log((options.spacing || 0.009) * Math.sqrt(step));
    const { x, y, z, rgb } = cloud;
    for (let i = 0, k = 0; i < cloud.n && k < count; i += step, k++) {
      const o = k * names.length;
      // The scan is Z up; if it is Y up, turn it first. The viewer shows files turned half a
      // turn about its Z axis, so the model is written pre-turned to come out upright.
      const fx = x[i], fy = options.yUp ? -z[i] : y[i], fz = options.yUp ? y[i] : z[i];
      f[o] = -fx; f[o + 1] = -fz; f[o + 2] = -fy;
      const r = rgb ? rgb[i * 3] : 170, g = rgb ? rgb[i * 3 + 1] : 170, b = rgb ? rgb[i * 3 + 2] : 170;
      f[o + 6] = (r / 255 - 0.5) / C0; f[o + 7] = (g / 255 - 0.5) / C0; f[o + 8] = (b / 255 - 0.5) / C0;
      f[o + 9] = 3.5;
      f[o + 10] = size; f[o + 11] = size; f[o + 12] = size;
      f[o + 13] = 1;
    }
    new Uint8Array(out, header.length).set(new Uint8Array(f.buffer));
    return out;
  }

  // ---------- Building the plan ----------

  function build(cloud, options = {}) {
    let { x: xs, y: ys, z: zs, n: count } = cloud;
    if (options.yUp) { const oldY = ys; ys = zs.map(v => -v); zs = oldY; }
    if (count < 2000) throw new Error("This scan has too few points to make a plan.");

    // Floor and ceiling: the two big horizontal planes in the height histogram.
    let zmin = Infinity, zmax = -Infinity;
    for (let i = 0; i < count; i++) { const z = zs[i]; if (z < zmin) zmin = z; if (z > zmax) zmax = z; }
    const bin = 0.02, nb = Math.max(8, Math.min(20000, Math.floor((zmax - zmin) / bin) + 2));
    const hist = new Int32Array(nb);
    for (let i = 0; i < count; i++) hist[Math.min(nb - 1, Math.max(0, Math.floor((zs[i] - zmin) / bin)))]++;
    const level = f => { const target = count * f; let acc = 0; for (let i = 0; i < nb; i++) { acc += hist[i]; if (acc >= target) return i; } return nb - 1; };
    const smooth = i => hist[Math.max(0, i - 1)] + hist[i] + hist[Math.min(nb - 1, i + 1)];
    const peak = (a, b) => { const lo = Math.max(0, Math.min(nb - 1, a)), hi = Math.max(0, Math.min(nb - 1, b)); let best = lo; for (let i = lo; i <= hi; i++) if (smooth(i) > smooth(best)) best = i; return best; };
    const low = level(0.005), high = level(0.995);
    let floorBin = peak(low, low + Math.max(5, Math.floor((high - low) * 0.35)));
    // A real floor has almost nothing under it. If a good share of the scan lies well below
    // the level found (it was a busy band of wall, not the floor), look again lower down.
    for (let tries = 0; tries < 30; tries++) {
      const under = floorBin - 13;
      if (under <= low) break;
      let below = 0;
      for (let i = 0; i < under; i++) below += hist[i];
      if (below < count * 0.08) break;
      floorBin = peak(low, under);
    }
    const floorZ = zmin + (floorBin + 0.5) * bin;
    let ceiling = null;
    const from = floorBin + 90, upTo = Math.min(high, floorBin + 180);   // 1.8 to 3.6 m above the floor
    // The ceiling is the first strong level above head height, not always the strongest: in a
    // house with two storeys the floor above can be busier than the ceiling under it.
    const firstPeak = (a, b) => {
      const top = peak(a, b), need = smooth(top) * 0.5;
      for (let i = Math.max(1, a); i <= Math.min(nb - 2, b); i++) if (smooth(i) >= need && smooth(i) >= smooth(i - 1) && smooth(i) >= smooth(i + 1)) return i;
      return top;
    };
    if (from < upTo) { const c = firstPeak(from, upTo); if (smooth(c) * 20 > smooth(floorBin)) ceiling = (c - floorBin) * 0.02; }
    // A storey above: another floor a little over the ground-floor ceiling, with headroom above it.
    let upper = null;
    {
      const g = floorBin + Math.round((ceiling ?? 2.6) / 0.02), first = g + 6, uf = peak(first, g + 40);
      if (uf > first && high - uf > 75 && smooth(uf) * 12 > smooth(floorBin)) {
        let uc = null;
        const a = uf + 90, b = Math.min(high, uf + 180);
        if (a < b) { const c = firstPeak(a, b); if (smooth(c) * 20 > smooth(uf)) uc = (c - uf) * 0.02; }
        upper = { floor: (uf - floorBin) * 0.02, ceiling: uc };
      }
    }

    // Squaring: keep the angle at which the wall points pile up into the sharpest lines.
    const pick = (lo, hi) => {
      let n = 0;
      for (let i = 0; i < count; i++) { const h = zs[i] - floorZ; if (h > lo && h < hi) n++; }
      const step = Math.max(1, Math.floor(n / 60000)), sx = [], sy = [];
      let k = 0;
      for (let i = 0; i < count; i++) { const h = zs[i] - floorZ; if (h > lo && h < hi) { if (k % step === 0) { sx.push(xs[i]); sy.push(ys[i]); } k++; } }
      return [sx, sy];
    };
    let [sx, sy] = pick(1.0, 1.9);
    if (sx.length < 3000) [sx, sy] = pick(0.3, 3.0);
    if (sx.length < 500) [sx, sy] = pick(-100, 100);
    let mx = 0, my = 0;
    for (let i = 0; i < sx.length; i++) { mx += sx[i]; my += sy[i]; }
    mx /= Math.max(1, sx.length); my /= Math.max(1, sx.length);
    let radius = 0.5;
    for (let i = 0; i < sx.length; i++) { sx[i] -= mx; sy[i] -= my; radius = Math.max(radius, Math.abs(sx[i]) + Math.abs(sy[i])); }
    radius += 0.2;
    const cell = 0.03, bins = Math.floor(2 * radius / cell) + 2;
    const hx = new Int32Array(bins), hy = new Int32Array(bins);
    const score = deg => {
      const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
      hx.fill(0); hy.fill(0);
      for (let i = 0; i < sx.length; i++) {
        const xr = sx[i] * c + sy[i] * s, yr = -sx[i] * s + sy[i] * c;
        hx[Math.min(bins - 1, Math.max(0, Math.floor((xr + radius) / cell)))]++;
        hy[Math.min(bins - 1, Math.max(0, Math.floor((yr + radius) / cell)))]++;
      }
      let total = 0;
      for (let i = 0; i < bins; i++) total += hx[i] * hx[i] + hy[i] * hy[i];
      return total;
    };
    let best = 0, bestScore = -1;
    for (let d = 0; d < 90; d++) { const v = score(d); if (v > bestScore) { bestScore = v; best = d; } }
    const coarse = best;
    for (let k = -10; k <= 10; k++) { const d = coarse + k * 0.1, v = score(d); if (v > bestScore) { bestScore = v; best = d; } }

    const extents = deg => {
      const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      // The whole scan is kept, at every height. Only a few far-off stray points (2 in 10,000
      // at each edge) are left outside, so one reflection cannot shrink everything else.
      for (let i = 0; i < count; i++) {
        const xr = xs[i] * c + ys[i] * s, yr = -xs[i] * s + ys[i] * c;
        if (xr < minX) minX = xr; if (xr > maxX) maxX = xr; if (yr < minY) minY = yr; if (yr > maxY) maxY = yr;
      }
      if (!(maxX > minX) || !(maxY > minY)) return { minX, maxX, minY, maxY };
      const nbx = Math.min(40000, Math.ceil((maxX - minX) / 0.05) + 1), nby = Math.min(40000, Math.ceil((maxY - minY) / 0.05) + 1);
      const kx = (nbx - 1) / (maxX - minX), ky = (nby - 1) / (maxY - minY), cxs = new Uint32Array(nbx), cys = new Uint32Array(nby);
      for (let i = 0; i < count; i++) { cxs[Math.floor((xs[i] * c + ys[i] * s - minX) * kx)]++; cys[Math.floor((-xs[i] * s + ys[i] * c - minY) * ky)]++; }
      const trim = (bins, lo, k) => {
        const allow = count * 0.0002; let a = 0, b = bins.length - 1, acc = 0;
        while (a < b && acc + bins[a] <= allow) acc += bins[a++];
        acc = 0; while (b > a && acc + bins[b] <= allow) acc += bins[b--];
        return [lo + a / k, lo + (b + 1) / k];
      };
      [minX, maxX] = trim(cxs, minX, kx); [minY, maxY] = trim(cys, minY, ky);
      return { minX, maxX, minY, maxY };
    };
    let ext = extents(best);
    if (ext.maxY - ext.minY > ext.maxX - ext.minX) { best += 90; ext = extents(best); }
    if (!(ext.maxX > ext.minX) || !(ext.maxY > ext.minY)) throw new Error("This scan could not be read.");
    if (best > 90) best -= 180;

    const pad = 0.3;
    const spanX = ext.maxX - ext.minX + 2 * pad, spanY = ext.maxY - ext.minY + 2 * pad;
    let res = 0.02;
    if (spanX * spanY / (res * res) > 12e6) res = Math.ceil(Math.sqrt(spanX * spanY / 12e6) * 100) / 100;
    const w = Math.ceil(spanX / res) + 1, h = Math.ceil(spanY / res) + 1;
    const ox = ext.minX - pad, oy = ext.minY - pad;

    const site = new Uint16Array(w * h), xrayUp = upper ? new Uint16Array(w * h) : null;
    const upLow = upper ? upper.floor + 0.15 : 0, upHigh = upper ? upper.floor + (upper.ceiling ?? 2.5) - 0.15 : 0;
    const xray = new Uint16Array(w * h), layerBits = new Uint32Array(w * h), flags = new Uint8Array(w * h);
    const top = Math.min(2.5, (ceiling ?? 2.65) - 0.15);
    const a = best * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
    for (let i = 0; i < count; i++) {
      const hgt = zs[i] - floorZ;
      const xr = xs[i] * ca + ys[i] * sa, yr = -xs[i] * sa + ys[i] * ca;
      const ix = Math.floor((xr - ox) / res), iy = Math.floor((yr - oy) / res);
      if (ix < 0 || iy < 0 || ix >= w || iy >= h) continue;
      const idx = iy * w + ix;
      // The site x-ray counts every point, whatever its height: roofs, trees and ground included.
      if (site[idx] < 65535) site[idx]++;
      if (xrayUp && hgt > upLow && hgt < upHigh && xrayUp[idx] < 65535) xrayUp[idx]++;
      if (hgt < -0.1 || hgt > 3.2) continue;
      if (hgt > 0.15 && hgt < top && xray[idx] < 65535) xray[idx]++;
      if (hgt >= 0.2 && hgt < 2.1) layerBits[idx] |= 1 << Math.min(18, Math.floor((hgt - 0.2) / 0.1));
      if (hgt > 0.45 && hgt < 0.55) flags[idx] |= 1;
      if (hgt > 1.0 && hgt < 1.1) flags[idx] |= 2;
      if (hgt > 1.55 && hgt < 1.65) flags[idx] |= 4;
      if (hgt > 2.0 && hgt < 2.1) flags[idx] |= 8;
      if (Math.abs(hgt) < 0.06) flags[idx] |= 16;
    }
    const layers = new Uint8Array(w * h);
    let floorCells = 0;
    for (let i = 0; i < w * h; i++) {
      let v = layerBits[i], c = 0;
      while (v) { v &= v - 1; c++; }
      layers[i] = c;
    }
    // Floor area is counted in blocks of 3 x 3 cells, so thinly scanned floor still counts.
    const bw = Math.ceil(w / 3), bh = Math.ceil(h / 3), blocks = new Uint8Array(bw * bh);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (flags[y * w + x] & 16) blocks[Math.floor(y / 3) * bw + Math.floor(x / 3)] = 1;
    for (let i = 0; i < blocks.length; i++) floorCells += blocks[i];

    // Trace wall faces: long straight runs of cells occupied over most of the wall height.
    const occ = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) occ[i] = layers[i] >= 10 ? 1 : 0;
    const minRun = Math.max(3, Math.round(0.30 / res)), maxGap = Math.max(1, Math.round(0.06 / res)), near = Math.max(2, Math.round(0.06 / res));
    const transpose = src => { const out = new Uint8Array(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[x * h + y] = src[y * w + x]; return out; };
    const vertical = detect(occ, w, h, minRun, maxGap, near);
    const occT = transpose(occ), flagsT = transpose(flags);
    const horizontal = detect(occT, h, w, minRun, maxGap, near);

    const segments = [], openings = [];
    for (const r of vertical) { const x = ox + (r.pos + 0.5) * res; segments.push({ a: [x, oy + r.s * res], b: [x, oy + (r.e + 1) * res] }); }
    for (const r of horizontal) { const y = oy + (r.pos + 0.5) * res; segments.push({ a: [ox + r.s * res, y], b: [ox + (r.e + 1) * res, y] }); }
    for (const g of gaps(vertical, flags, w, h, near, res)) { const x = ox + (g.pos + 0.5) * res; openings.push({ kind: g.kind, a: [x, oy + g.s * res], b: [x, oy + (g.e + 1) * res] }); }
    for (const g of gaps(horizontal, flagsT, h, w, near, res)) { const y = oy + (g.pos + 0.5) * res; openings.push({ kind: g.kind, a: [ox + g.s * res, y], b: [ox + (g.e + 1) * res, y] }); }

    return { n: count, rotation: best, floorZ, ceiling, res, ox, oy, w, h, area: floorCells * 9 * res * res,
             segments, openings, xray, xrayUp, upper, site, layers, flags };
  }

  // Runs along the rows direction (constant column) in a w x h grid.
  function detect(occ, w, h, minRun, maxGap, near) {
    const cands = [];
    const close = (c, s, e) => {
      if (e - s < minRun) return;
      let n0 = 0, n1 = 0, n2 = 0;
      for (let r = s; r <= e; r++) { const i = r * w + c; n0 += occ[i - 1]; n1 += occ[i]; n2 += occ[i + 1]; }
      const total = n0 + n1 + n2;
      if (total * 2 < e - s || total === 0) return;
      cands.push({ pos: c - 1 + (n1 + 2 * n2) / total, s, e, weight: total });
    };
    for (let c = 1; c < w - 1; c++) {
      let start = -1, last = -1;
      for (let r = 0; r < h; r++) {
        const i = r * w + c;
        if (occ[i - 1] || occ[i] || occ[i + 1]) {
          if (start < 0) start = r;
          else if (r - last > maxGap + 1) { close(c, start, last); start = r; }
          last = r;
        }
      }
      if (start >= 0) close(c, start, last);
    }
    cands.sort((p, q) => q.weight - p.weight);
    const keep = [];
    for (const c of cands) {
      let dup = false;
      for (const k of keep) {
        if (Math.abs(c.pos - k.pos) <= near && Math.min(c.e, k.e) - Math.max(c.s, k.s) > 0.3 * (c.e - c.s)) { dup = true; break; }
      }
      if (!dup) keep.push(c);
    }
    return keep;
  }

  // Gaps between two wall faces on one line: wall at 500 mm but not above is a window;
  // nothing at 500 or 1050 mm is a doorway.
  function gaps(runs, flags, w, h, near, res) {
    const out = [];
    for (const a of runs) {
      let b = null;
      for (const r of runs) if (r.s > a.e && Math.abs(r.pos - a.pos) <= near && (!b || r.s < b.s)) b = r;
      if (!b) continue;
      const s = a.e + 1, e = b.s - 1;
      if (e < s) continue;
      const size = (e - s + 1) * res;
      if (size < 0.45 || size > 3.5) continue;
      const c = Math.round((a.pos + b.pos) / 2), c0 = Math.max(0, c - near), c1 = Math.min(w - 1, c + near);
      let n500 = 0, n1050 = 0;
      for (let r = s; r <= e; r++) {
        let bits = 0;
        for (let x = c0; x <= c1; x++) bits |= flags[r * w + x];
        if (bits & 1) n500++;
        if (bits & 2) n1050++;
      }
      const rows = e - s + 1, f500 = n500 / rows, f1050 = n1050 / rows;
      if (f500 >= 0.6) out.push({ kind: "window", pos: (a.pos + b.pos) / 2, s, e });
      else if (f500 < 0.3 && f1050 < 0.3 && size <= 1.3) out.push({ kind: "door", pos: (a.pos + b.pos) / 2, s, e });
    }
    return out;
  }

  // ---------- Pictures and files ----------

  const LAYERS = [
    { id: "plan", name: "Plan", title: "Floor plan from the scan" },
    { id: "xray", name: "X-ray ground", title: "X-ray of the ground floor: scan points between floor and ceiling, nothing drawn on top", sheet: "x-ray ground floor" },
    { id: "xfirst", name: "X-ray first", title: "X-ray of the first floor: scan points between its floor and ceiling, nothing drawn on top", sheet: "x-ray first floor" },
    { id: "site", name: "X-ray top", title: "X-ray top plan: every scan point seen from above, nothing drawn on top", sheet: "x-ray top plan" },
    { id: "s500", name: "500", title: "Slice 500 mm above floor", bit: 1 },
    { id: "s1050", name: "1050", title: "Slice 1050 mm above floor", bit: 2 },
    { id: "s1600", name: "1600", title: "Slice 1600 mm above floor", bit: 4 },
    { id: "s2050", name: "2050", title: "Slice 2050 mm above floor", bit: 8 },
    { id: "both", name: "Both", title: "Slices 500 mm (red) and 1050 mm (blue)" },
  ];

  // One pixel per grid cell, plan +y at the top.
  function image(plan, layerId) {
    const { w, h, xray, layers, flags } = plan;
    const img = new ImageData(w, h), px = img.data;
    let peakLog = 1;
    if (layerId === "plan") { let m = 1; for (let i = 0; i < xray.length; i++) if (xray[i] > m) m = xray[i]; peakLog = Math.log(1 + m); }
    const bit = (LAYERS.find(l => l.id === layerId) || {}).bit || 0;
    if (layerId === "site" || layerId === "xray" || layerId === "xfirst") {
      // Pure x-ray, white on black. Brightness follows the logarithm of how many points fall in
      // each cell, so thin ground and dense walls both show. The top 0.1% of cells are full white.
      const site = layerId === "site" ? plan.site : layerId === "xray" ? xray : (plan.xrayUp || new Uint16Array(w * h)), counts = new Uint32Array(65536);
      let filled = 0;
      for (let i = 0; i < site.length; i++) if (site[i]) { counts[site[i]]++; filled++; }
      let top = 1, acc = 0;
      for (let v = 65535; v > 0; v--) { acc += counts[v]; if (acc >= filled * 0.001) { top = v; break; } }
      const scale = 1 / Math.log(1 + Math.max(2, top)), tone = new Uint8Array(65536);
      for (let v = 1; v < 65536; v++) tone[v] = Math.round(255 * Math.pow(Math.min(1, Math.log(1 + v) * scale), 0.9));
      for (let y = 0; y < h; y++) {
        const row = (h - 1 - y) * w * 4;
        for (let x = 0; x < w; x++) { const o = row + x * 4, t = tone[site[y * w + x]]; px[o] = px[o + 1] = px[o + 2] = t; px[o + 3] = 255; }
      }
      return img;
    }
    for (let y = 0; y < h; y++) {
      const row = (h - 1 - y) * w * 4;
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        let r = 255, g = 255, b = 255;
        if (layerId === "plan") {
          if (layers[i] >= 12) { r = g = b = 15; }
          else if (xray[i] > 0) { r = g = b = 255 - Math.min(70, 70 * Math.log(1 + xray[i]) / peakLog); }
        } else if (layerId === "both") {
          const lo = flags[i] & 1, mid = flags[i] & 2;
          if (lo && mid) { r = g = b = 40; } else if (lo) { r = 230; g = 60; b = 60; } else if (mid) { r = 30; g = 90; b = 230; }
        } else if (flags[i] & bit) { r = g = b = 20; }
        const o = row + x * 4;
        px[o] = r; px[o + 1] = g; px[o + 2] = b; px[o + 3] = 255;
      }
    }
    return img;
  }

  function dxf(plan) {
    const layers = [["A-WALL-TRACE", 7], ["A-GLAZ", 5], ["A-DOOR", 30], ["Z-PC-SLICE-500", 4], ["Z-PC-SLICE-1050", 8]];
    const f = m => (m * 1000).toFixed(1);
    const out = ["0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1009\n0\nENDSEC\n", `0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nLAYER\n70\n${layers.length}\n`];
    for (const [name, color] of layers) out.push(`0\nLAYER\n2\n${name}\n70\n0\n62\n${color}\n6\nCONTINUOUS\n`);
    out.push("0\nENDTAB\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n");
    const line = (a, b, layer) => out.push(`0\nLINE\n8\n${layer}\n10\n${f(a[0])}\n20\n${f(a[1])}\n30\n0.0\n11\n${f(b[0])}\n21\n${f(b[1])}\n31\n0.0\n`);
    for (const s of plan.segments) line(s.a, s.b, "A-WALL-TRACE");
    for (const o of plan.openings) line(o.a, o.b, o.kind === "window" ? "A-GLAZ" : "A-DOOR");
    const points = (bit, layer) => {
      let total = 0;
      for (let i = 0; i < plan.flags.length; i++) if (plan.flags[i] & bit) total++;
      const step = Math.max(1, Math.floor(total / 40000));
      let k = 0;
      for (let y = 0; y < plan.h; y++) for (let x = 0; x < plan.w; x++) {
        if (!(plan.flags[y * plan.w + x] & bit)) continue;
        if (k++ % step === 0) out.push(`0\nPOINT\n8\n${layer}\n10\n${f(plan.ox + (x + 0.5) * plan.res)}\n20\n${f(plan.oy + (y + 0.5) * plan.res)}\n30\n0.0\n`);
      }
    };
    points(1, "Z-PC-SLICE-500");
    points(2, "Z-PC-SLICE-1050");
    out.push("0\nENDSEC\n0\nEOF\n");
    return out.join("");
  }

  // A doorway through a partition shows up on both wall faces: count it once.
  function countOpenings(plan, kind) {
    const list = plan.openings.filter(o => o.kind === kind), used = new Array(list.length).fill(false);
    let n = 0;
    for (let i = 0; i < list.length; i++) {
      if (used[i]) continue;
      n++;
      const a = list[i], vertical = Math.abs(a.a[0] - a.b[0]) < 1e-6, axis = vertical ? 1 : 0, across = vertical ? 0 : 1;
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        if (used[j] || (Math.abs(b.a[0] - b.b[0]) < 1e-6) !== vertical) continue;
        if (Math.abs(a.a[across] - b.a[across]) > 0.45) continue;
        const overlap = Math.min(a.b[axis], b.b[axis]) - Math.max(a.a[axis], b.a[axis]);
        if (overlap > 0.6 * Math.min(a.b[axis] - a.a[axis], b.b[axis] - b.a[axis])) used[j] = true;
      }
    }
    return n;
  }

  // Keeps only the points inside a rectangle drawn on the plan (box.a and box.b are opposite
  // corners in plan metres). The result is a new cloud to build a plan from.
  function crop(cloud, plan, box, options = {}) {
    const a = plan.rotation * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
    const x0 = Math.min(box.a[0], box.b[0]), x1 = Math.max(box.a[0], box.b[0]), y0 = Math.min(box.a[1], box.b[1]), y1 = Math.max(box.a[1], box.b[1]);
    const keep = new Uint32Array(cloud.n);
    let n = 0;
    for (let i = 0; i < cloud.n; i++) {
      const px = cloud.x[i], py = options.yUp ? -cloud.z[i] : cloud.y[i];
      const xr = px * ca + py * sa, yr = -px * sa + py * ca;
      if (xr >= x0 && xr <= x1 && yr >= y0 && yr <= y1) keep[n++] = i;
    }
    const x = new Float32Array(n), y = new Float32Array(n), z = new Float32Array(n), rgb = cloud.rgb ? new Uint8Array(n * 3) : null;
    for (let k = 0; k < n; k++) {
      const i = keep[k];
      x[k] = cloud.x[i]; y[k] = cloud.y[i]; z[k] = cloud.z[i];
      if (rgb) { rgb[k * 3] = cloud.rgb[i * 3]; rgb[k * 3 + 1] = cloud.rgb[i * 3 + 1]; rgb[k * 3 + 2] = cloud.rgb[i * 3 + 2]; }
    }
    return { x, y, z, n, rgb, coloured: cloud.coloured, total: cloud.total, origin: cloud.origin };
  }

  return { parse, sample, build, image, crop, dxf, countOpenings, splatPLY, LAYERS };
})();

// Also reachable as window.SurwayEngine, for pages that load this file on demand.
if (typeof window !== "undefined") window.SurwayEngine = SurwayEngine;
