/* ============================================================================
 * SEPCS Web App — Front-End Module 1/3: Charts, EV SVG & Tab Navigation
 * ============================================================================
 * Chịu trách nhiệm:
 * - Vẽ biểu đồ Sparkline & Canvas nhiệt độ/công suất từng ô sạc
 * - Tạo hình minh họa xe điện (EV SVG) theo góc lệch và trạng thái sạc
 * - Điều hướng tab sạch (không dùng #hash), mobile drawer và chế độ khóa ô đơn
 * ============================================================================ */
"use strict";

/* ==================== SPARKLINE CANVASES ==================== */
function seedSparklineFromSafety(safety) {
  const series = Array.isArray(safety?.series) ? safety.series : [];
  if (series.length > 0 && appState.spark.temps.length === 0) {
    const slice = series.slice(-28);
    appState.spark.temps = slice.map((r) => {
      const v = r?.sensors?.temperature;
      return v === null || v === undefined ? null : Number(v);
    });
    appState.spark.gases = slice.map((r) => {
      const v = r?.sensors?.gas;
      return v === null || v === undefined ? null : Number(v);
    });
  }
  const tele = getTelemetry();
  while (appState.spark.temps.length < 28) {
    appState.spark.temps.unshift(tele.temp ?? 29.4);
    appState.spark.gases.unshift(tele.gas ?? 12.0);
  }
}

function pushSparkPoint(tempVal, gasVal) {
  appState.spark.temps.push(tempVal);
  appState.spark.gases.push(gasVal);
  if (appState.spark.temps.length > 32) appState.spark.temps.shift();
  if (appState.spark.gases.length > 32) appState.spark.gases.shift();
}

function ensureBayHistory(slotId) {
  if (!appState.bayHistory[slotId]) {
    appState.bayHistory[slotId] = { temps: [], powers: [] };
  }
  return appState.bayHistory[slotId];
}

function seedBayHistories(force) {
  const slots = appState.parking?.slots || [];
  const tele = getTelemetry();
  const camInfo = getCameraInfo();
  slots.forEach((slot) => {
    const hist = ensureBayHistory(slot.id);
    if (!force && hist.temps.length >= 28 && hist.powers.length >= 28) return;
    const plugged = isBayMeasuringTemp(slot, tele, camInfo);
    const tVal =
      plugged && tele.tempOk && Number.isFinite(Number(slot.temperature))
        ? Number(slot.temperature)
        : null;
    const pVal = computeBayPower(slot, tele).watts;
    hist.temps = Array(28).fill(tVal);
    hist.powers = Array(28).fill(pVal);
  });
}

function pushBayHistoryStep(tele, applyRipple) {
  const slots = appState.parking?.slots || [];
  if (!slots.length) return;
  const info = tele || getTelemetry();
  const camInfo = getCameraInfo();
  const doRipple = Boolean(applyRipple) && !appState.reducedMotion;

  slots.forEach((slot, idx) => {
    const hist = ensureBayHistory(slot.id);
    if (hist.temps.length === 0 || hist.powers.length === 0) {
      seedBayHistories(false);
    }

    const plugged = isBayMeasuringTemp(slot, info, camInfo);
    if (!plugged) {
      if (hist.temps.some((v) => v !== null && v !== undefined)) {
        hist.temps = Array(28).fill(null);
      } else {
        hist.temps.push(null);
        if (hist.temps.length > 32) hist.temps.shift();
      }
    } else {
      let nextTemp = null;
      const prevT = hist.temps[hist.temps.length - 1];
      const wasNull = prevT === null || prevT === undefined || !Number.isFinite(prevT);
      if (info.tempOk && Number.isFinite(Number(slot.temperature))) {
        const targetT = Number(slot.temperature);
        if (!applyRipple || wasNull) {
          nextTemp = Number(targetT.toFixed(2));
        } else {
          const rippleT = doRipple ? Math.sin(appState.spark.phase + idx * 0.7) * 0.12 : 0;
          nextTemp = Number((prevT + (targetT - prevT) * 0.35 + rippleT).toFixed(2));
        }
      }
      if (wasNull && nextTemp !== null) {
        hist.temps.push(nextTemp);
        if (hist.temps.length > 32) hist.temps.shift();
      }
      hist.temps.push(nextTemp);
      if (hist.temps.length > 32) hist.temps.shift();
    }

    const watts = computeBayPower(slot, info).watts;
    let nextPower = 0;
    if (watts > 0) {
      const rippleP = doRipple ? Math.cos(appState.spark.phase * 1.15 + idx * 0.6) * 0.04 : 0;
      nextPower = Number(Math.max(0, watts + rippleP).toFixed(2));
    }

    hist.powers.push(nextPower);
    if (hist.powers.length > 32) hist.powers.shift();
  });
}

function drawTrace(ctx, values, padL, stepX, toY, color, width, fillGrad, bottom) {
  let seg = [];
  const flush = () => {
    if (seg.length < 2) {
      seg = [];
      return;
    }
    if (fillGrad) {
      ctx.beginPath();
      seg.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.lineTo(seg[seg.length - 1][0], bottom);
      ctx.lineTo(seg[0][0], bottom);
      ctx.closePath();
      ctx.fillStyle = fillGrad;
      ctx.fill();
    }
    ctx.beginPath();
    seg.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
    seg = [];
  };

  let last = null;
  values.forEach((v, i) => {
    if (v === null || v === undefined || !Number.isFinite(v)) {
      flush();
      return;
    }
    const pt = [padL + i * stepX, toY(v)];
    seg.push(pt);
    last = pt;
  });
  flush();

  if (last) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(last[0], last[1], 3, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawSparklineCanvas(canvas, tele, mode) {
  if (!canvas || canvas.offsetParent === null) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const info = tele || getTelemetry();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  const cssW = Math.max(220, Math.round(rect.width || canvas.width || 520));
  const cssH = Math.max(92, Math.round(rect.height || 108));
  if (canvas.width !== cssW * dpr || canvas.height !== cssH * dpr) {
    canvas.width = cssW * dpr;
    canvas.height = cssH * dpr;
  }

  const pal = getChartPalette();
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, cssW, cssH);

  const padL = 8;
  const padR = 58;
  const padT = 12;
  const padB = 10;
  const plotW = Math.max(60, cssW - padL - padR);
  const plotH = Math.max(44, cssH - padT - padB);

  ctx.strokeStyle = pal.grid;
  ctx.lineWidth = 1;
  for (let i = 0; i <= 3; i++) {
    const y = Math.round(padT + (plotH * i) / 3) + 0.5;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();
  }

  const tempToY = (t) => padT + plotH * (1 - (Math.max(20, Math.min(70, t)) - 20) / 50);
  const gasToY = (g) => padT + plotH * (1 - Math.max(0, Math.min(100, g)) / 100);

  const showTemp = mode === "both" || mode === "temp";
  const showGas = mode === "both" || mode === "gas";
  const tempIdle = showTemp && isTempIdle(info);

  if (showTemp) {
    const y60 = Math.round(tempToY(60)) + 0.5;
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = tempIdle ? pal.errLineMuted : pal.errLine;
    ctx.beginPath();
    ctx.moveTo(padL, y60);
    ctx.lineTo(padL + plotW, y60);
    ctx.stroke();
    ctx.restore();

    ctx.font = "600 11px ui-monospace, Menlo, Consolas, monospace";
    ctx.textAlign = "left";
    ctx.fillStyle = tempIdle ? pal.errLabelMuted : pal.errText;
    ctx.fillText("60°C", padL + 4, Math.max(padT + 11, y60 - 4));
  } else if (showGas) {
    const y95 = Math.round(gasToY(95)) + 0.5;
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = pal.errLine;
    ctx.beginPath();
    ctx.moveTo(padL, y95);
    ctx.lineTo(padL + plotW, y95);
    ctx.stroke();
    ctx.restore();

    ctx.font = "600 11px ui-monospace, Menlo, Consolas, monospace";
    ctx.textAlign = "left";
    ctx.fillStyle = pal.errText;
    ctx.fillText("95%", padL + 4, Math.max(padT + 11, y95 - 4));
  }

  const temps = appState.spark.temps;
  const gases = appState.spark.gases;
  const stepX = plotW / Math.max(1, temps.length - 1);

  if (showTemp && !tempIdle && temps.length > 1) {
    const tColor = !info.online
      ? pal.warn
      : info.temp === null || info.temp >= 60
        ? pal.err
        : info.temp >= 40
          ? pal.warn
          : pal.green;
    const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    grad.addColorStop(
      0,
      !info.online
        ? pal.warnFill
        : info.temp !== null && info.temp >= 60
          ? pal.errFill
          : pal.greenFill
    );
    grad.addColorStop(1, pal.fadeEnd);
    drawTrace(ctx, temps, padL, stepX, tempToY, tColor, 2, grad, padT + plotH);
  }

  if (showGas && gases.length > 1) {
    const gColor = !info.online
      ? pal.muted
      : info.gas !== null && info.gas >= 95
        ? pal.err
        : pal.warn;
    const grad = mode === "gas" ? ctx.createLinearGradient(0, padT, 0, padT + plotH) : null;
    if (grad) {
      grad.addColorStop(0, info.gas >= 95 ? pal.errFill : pal.warnFill);
      grad.addColorStop(1, pal.fadeEnd);
    }
    drawTrace(ctx, gases, padL, stepX, gasToY, gColor, 1.8, grad, padT + plotH);
  }

  ctx.font = "600 11px ui-monospace, Menlo, Consolas, monospace";
  if (!info.online) {
    ctx.textAlign = "left";
    ctx.fillStyle = pal.warnText;
    ctx.fillText("MẤT WI-FI · SỐ ĐO CUỐI", padL + 42, padT + 12);
  } else if (showTemp && !info.tempOk) {
    ctx.textAlign = "left";
    ctx.fillStyle = pal.errText;
    ctx.fillText("LỖI CẢM BIẾN", padL + 42, padT + 12);
  } else if (mode === "temp" && tempIdle) {
    ctx.textAlign = "center";
    ctx.fillStyle = pal.muted;
    ctx.fillText(
      "CHƯA CÓ ĐIỆN · CHƯA ĐO NHIỆT",
      Math.round(padL + plotW / 2),
      Math.round(padT + plotH * 0.78),
      Math.max(120, plotW - 8)
    );
  }

  ctx.textAlign = "right";
  let labelY = padT + 14;
  if (showTemp) {
    ctx.fillStyle = tempIdle
      ? pal.muted
      : !info.tempOk
        ? pal.errText
        : !info.online
          ? pal.warnText
          : info.temp >= 60
            ? pal.errText
            : info.temp >= 40
              ? pal.warn
              : pal.green;
    ctx.fillText(
      tempIdle || info.temp === null ? "-- °C" : info.tempOk ? `${info.temp.toFixed(1)}°C` : "LỖI",
      cssW - 6,
      labelY
    );
    labelY += 20;
  }
  if (showGas) {
    ctx.fillStyle = !info.gasOk
      ? pal.errText
      : !info.online
        ? pal.warnText
        : info.gas >= 95
          ? pal.errText
          : info.gas >= 40
            ? pal.warn
            : pal.green;
    ctx.fillText(info.gasOk ? `${Math.round(info.gas)}%` : "LỖI", cssW - 6, labelY);
  }

  ctx.restore();
}

function drawBayTempChart(canvas, slot, tele, isPlugged) {
  if (!canvas || !slot || canvas.offsetParent === null) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const info = tele || getTelemetry();
  const plugged =
    typeof isPlugged === "boolean" ? isPlugged : isBayPlugged(slot, getCameraInfo());
  const hist = ensureBayHistory(slot.id);
  if (hist.temps.length < 2) seedBayHistories(false);

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  const cssW = Math.max(180, Math.round(rect.width || canvas.width || 440));
  const cssH = Math.max(68, Math.round(rect.height || 84));
  if (canvas.width !== cssW * dpr || canvas.height !== cssH * dpr) {
    canvas.width = cssW * dpr;
    canvas.height = cssH * dpr;
  }

  const pal = getChartPalette();
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, cssW, cssH);

  const padL = 8;
  const padR = 54;
  const padT = 10;
  const padB = 9;
  const plotW = Math.max(60, cssW - padL - padR);
  const plotH = Math.max(36, cssH - padT - padB);

  ctx.strokeStyle = pal.grid;
  ctx.lineWidth = 1;
  for (let i = 0; i <= 2; i++) {
    const y = Math.round(padT + (plotH * i) / 2) + 0.5;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();
  }

  const tempToY = (t) => padT + plotH * (1 - (Math.max(20, Math.min(70, t)) - 20) / 50);
  const y50 = Math.round(tempToY(60)) + 0.5;

  if (!plugged) {
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = pal.errLineMuted;
    ctx.beginPath();
    ctx.moveTo(padL, y50);
    ctx.lineTo(padL + plotW, y50);
    ctx.stroke();
    ctx.restore();

    ctx.font = "600 10.5px ui-monospace, Menlo, Consolas, monospace";
    ctx.textAlign = "left";
    ctx.fillStyle = pal.errLabelMuted;
    ctx.fillText("60°C", padL + 4, Math.max(padT + 10, y50 - 3));

    ctx.textAlign = "center";
    ctx.fillStyle = pal.muted;
    ctx.fillText(
      (!isBayPlugged(slot, getCameraInfo())
        ? "CHƯA CẮM SÚNG · CHƯA ĐO NHIỆT"
        : slot.chargeFull
          ? "ĐÃ SẠC ĐẦY · NGỪNG ĐO NHIỆT"
          : "CHƯA CÓ ĐIỆN · CHƯA ĐO NHIỆT"),
      Math.round(padL + plotW / 2),
      Math.round(padT + plotH * 0.78),
      Math.max(120, plotW - 8)
    );

    ctx.textAlign = "right";
    ctx.fillStyle = pal.muted;
    ctx.fillText("-- °C", cssW - 6, padT + 13);

    ctx.restore();
    return;
  }

  ctx.save();
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = pal.errLine;
  ctx.beginPath();
  ctx.moveTo(padL, y50);
  ctx.lineTo(padL + plotW, y50);
  ctx.stroke();
  ctx.restore();

  ctx.font = "600 10.5px ui-monospace, Menlo, Consolas, monospace";
  ctx.textAlign = "left";
  ctx.fillStyle = pal.errText;
  ctx.fillText("60°C", padL + 4, Math.max(padT + 10, y50 - 3));

  const slotTemp = Number(slot.temperature);
  const isHot = !info.tempOk || slotTemp >= 60;
  const isWarn = !isHot && (!info.online || slotTemp >= 40);
  const tColor = isHot ? pal.err : isWarn ? pal.warn : pal.green;

  const temps = hist.temps;
  if (temps.length > 1) {
    const stepX = plotW / Math.max(1, temps.length - 1);
    const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    grad.addColorStop(0, isHot ? pal.errFill : isWarn ? pal.warnFill : pal.greenFill);
    grad.addColorStop(1, pal.fadeEnd);
    drawTrace(ctx, temps, padL, stepX, tempToY, tColor, 2, grad, padT + plotH);
  }

  if (!info.online) {
    ctx.textAlign = "left";
    ctx.fillStyle = pal.warnText;
    ctx.fillText("MẤT WI-FI", padL + 40, padT + 11);
  } else if (!info.tempOk) {
    ctx.textAlign = "left";
    ctx.fillStyle = pal.errText;
    ctx.fillText("LỖI CẢM BIẾN", padL + 40, padT + 11);
  }

  ctx.textAlign = "right";
  ctx.fillStyle = isHot ? pal.errText : !info.online ? pal.warnText : isWarn ? pal.warn : pal.green;
  ctx.fillText(info.tempOk ? `${slotTemp.toFixed(1)}°C` : "LỖI", cssW - 6, padT + 13);

  ctx.restore();
}

function drawBayPowerChart(canvas, slot, tele) {
  if (!canvas || !slot || canvas.offsetParent === null) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const info = tele || getTelemetry();
  const hist = ensureBayHistory(slot.id);
  if (hist.powers.length < 2) seedBayHistories(false);

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  const cssW = Math.max(180, Math.round(rect.width || canvas.width || 440));
  const cssH = Math.max(68, Math.round(rect.height || 84));
  if (canvas.width !== cssW * dpr || canvas.height !== cssH * dpr) {
    canvas.width = cssW * dpr;
    canvas.height = cssH * dpr;
  }

  const pal = getChartPalette();
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, cssW, cssH);

  const padL = 8;
  const padR = 54;
  const padT = 10;
  const padB = 9;
  const plotW = Math.max(60, cssW - padL - padR);
  const plotH = Math.max(36, cssH - padT - padB);

  ctx.strokeStyle = pal.grid;
  ctx.lineWidth = 1;
  for (let i = 0; i <= 2; i++) {
    const y = Math.round(padT + (plotH * i) / 2) + 0.5;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();
  }

  const pwrToY = (w) => padT + plotH * (1 - Math.max(0, Math.min(5, w)) / 5);

  const yRef = Math.round(pwrToY(2.5)) + 0.5;
  ctx.save();
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = pal.greenRef;
  ctx.beginPath();
  ctx.moveTo(padL, yRef);
  ctx.lineTo(padL + plotW, yRef);
  ctx.stroke();
  ctx.restore();

  ctx.font = "600 10.5px ui-monospace, Menlo, Consolas, monospace";
  ctx.textAlign = "left";
  ctx.fillStyle = pal.muted;
  ctx.fillText("2.5W", padL + 4, Math.max(padT + 10, yRef - 3));

  const power = computeBayPower(slot, info);
  const isTripped =
    slot.occupancy === "UNDER_REPAIR" ||
    info.isAlarm ||
    appState.pcccAlarm ||
    appState.actuators.relayD22 === "TRIPPED";

  let pColor = pal.mutedLine;
  let grad = null;
  if (isTripped) {
    pColor = pal.err;
    grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    grad.addColorStop(0, pal.errFill);
    grad.addColorStop(1, pal.fadeEnd);
  } else if (power.watts > 0) {
    pColor = pal.green;
    grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    grad.addColorStop(0, pal.greenFill);
    grad.addColorStop(1, pal.fadeEnd);
  }

  const powers = hist.powers;
  if (powers.length > 1) {
    const stepX = plotW / Math.max(1, powers.length - 1);
    drawTrace(ctx, powers, padL, stepX, pwrToY, pColor, 2, grad, padT + plotH);
  }

  if (isTripped) {
    ctx.textAlign = "left";
    ctx.fillStyle = pal.errText;
    ctx.fillText("ĐÃ NGẮT", padL + 40, padT + 11);
  } else if (!info.online) {
    ctx.textAlign = "left";
    ctx.fillStyle = pal.warnText;
    ctx.fillText("MẤT WI-FI", padL + 40, padT + 11);
  }

  ctx.textAlign = "right";
  ctx.fillStyle = isTripped ? pal.errText : power.watts > 0 ? pal.green : pal.muted;
  ctx.fillText(power.text, cssW - 6, padT + 13);

  ctx.restore();
}

function drawVisibleCanvases(tele) {
  const info = tele || getTelemetry();
  const camInfo = getCameraInfo();
  if (appState.activePage === "parking") {
    const slots = appState.parking?.slots || [];
    const singleLocked = isSingleBayLockMode() && appState.claimedBayIdx !== null;
    const activeBayIdx = singleLocked ? appState.claimedBayIdx : appState.selectedIdx;
    const slot = slots[activeBayIdx] || slots[0];
    if (slot) {
      drawBayTempChart($("pk-temp-chart"), slot, info, isBayMeasuringTemp(slot, info, camInfo));
      drawBayPowerChart($("pk-power-chart"), slot, info);
    }
  } else if (appState.activePage === "safety") {
    drawSparklineCanvas($("saf-sparkline"), info, "both");
  }
}

/* ==================== EV SVG HELPER ==================== */
function buildEvCarSvg(mode, alignment) {
  const light = isLightTheme();
  if (mode === "EMPTY") {
    return (
      '<svg viewBox="0 0 44 72" width="44" height="72" aria-hidden="true">' +
      `<rect x="5" y="6" width="34" height="60" rx="4" fill="none" stroke="${light ? "#c4c9d1" : "#363636"}" stroke-width="1.5" stroke-dasharray="4 3"/>` +
      `<path d="M24 24 L17 37 H22 L20 48 L28 34 H23 Z" fill="none" stroke="${light ? "#8c939e" : "#5a5a5a"}" stroke-width="1.4" stroke-linejoin="round"/>` +
      "</svg>"
    );
  }
  const isBadAlign = alignment === "MISALIGNED" || alignment === "TILTED";
  const isConfirmOrRes = mode === "CONFIRMING" || mode === "RESERVED";
  const stroke =
    mode === "FAULT"
      ? light ? "#dc2626" : "#ff4d4f"
      : isBadAlign
        ? light ? "#d97706" : "#f5a623"
        : mode === "CHARGING"
          ? light ? "#4a7c00" : "#76b900"
          : isConfirmOrRes
            ? light ? "#0284c7" : "#38bdf8"
            : light ? "#4b5563" : "#cfcfcf";
  const fill =
    mode === "FAULT"
      ? light ? "#fee2e2" : "#2a1011"
      : isBadAlign
        ? light ? "#fef3c7" : "#241b0b"
        : mode === "CHARGING"
          ? light ? "#e4f3c8" : "#131f0a"
          : isConfirmOrRes
            ? light ? "#e0f2fe" : "#0b1c29"
            : light ? "#ffffff" : "#1e1e1e";
  const wheelFill = light ? "#6b7280" : "#444";
  const glassFill = light ? "#1f2937" : "#0d0d0d";
  const glassStroke = light ? "#4b5563" : "#3a3a3a";
  const lampFill = light ? "#76b900" : "#d6d6d6";
  const badge =
    mode === "CHARGING"
      ? `<path d="M23.5 29 L18.5 37 H22 L20.5 44 L26 35.5 H22.5 Z" fill="${light ? "#3f6f00" : "#76b900"}"/>`
      : mode === "FAULT"
        ? `<path d="M18 32 L26 40 M26 32 L18 40" stroke="${light ? "#dc2626" : "#ff4d4f"}" stroke-width="2" stroke-linecap="square"/>`
        : isBadAlign
          ? `<path d="M22 31 V37 M22 40.5 V41.5" stroke="${light ? "#d97706" : "#f5a623"}" stroke-width="2.2" stroke-linecap="round"/>`
          : isConfirmOrRes
            ? `<circle cx="22" cy="36" r="4.5" fill="none" stroke="${light ? "#0284c7" : "#38bdf8"}" stroke-width="1.6"/>`
            : `<rect x="18" y="34" width="8" height="4" rx="1" fill="${light ? "#6b7280" : "#8a8a8a"}"/>`;

  return (
    '<svg viewBox="0 0 44 72" width="44" height="72" aria-hidden="true">' +
    `<rect x="4" y="13" width="3" height="10" rx="1" fill="${wheelFill}"/>` +
    `<rect x="37" y="13" width="3" height="10" rx="1" fill="${wheelFill}"/>` +
    `<rect x="4" y="49" width="3" height="10" rx="1" fill="${wheelFill}"/>` +
    `<rect x="37" y="49" width="3" height="10" rx="1" fill="${wheelFill}"/>` +
    `<rect x="7" y="5" width="30" height="62" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="1.6"/>` +
    `<path d="M12 18 Q22 14 32 18 L30 27 Q22 25 14 27 Z" fill="${glassFill}" stroke="${glassStroke}" stroke-width="1"/>` +
    `<path d="M14 48 Q22 50 30 48 L31 56 Q22 59 13 56 Z" fill="${glassFill}" stroke="${glassStroke}" stroke-width="1"/>` +
    `<rect x="12" y="7" width="6" height="2" rx="1" fill="${lampFill}"/>` +
    `<rect x="26" y="7" width="6" height="2" rx="1" fill="${lampFill}"/>` +
    badge +
    "</svg>"
  );
}

/* ==================== CLEAN TAB NAVIGATION (NO URL HASH) ==================== */
const PAGE_SESSION_KEY = "sepcs_active_page";

function parseInitialPage() {
  try {
    window.sessionStorage.removeItem(PAGE_SESSION_KEY);
  } catch (_) {}
  const legacyHash = (window.location.hash || "").replace(/^#/, "").trim().toLowerCase();
  if (getAllowedPages().includes(legacyHash)) {
    try {
      if (window.location.protocol !== "file:" && window.history?.replaceState) {
        window.history.replaceState(null, "", window.location.pathname + window.location.search);
      }
    } catch (_) {}
    return legacyHash;
  }
  return "parking";
}

function setActivePage(pageKey) {
  const allowed = getAllowedPages();
  const target = allowed.includes(pageKey) ? pageKey : "parking";
  appState.activePage = target;

  PAGES.forEach((key) => {
    const sec = $(`page-${key}`);
    if (sec) sec.hidden = key !== target;
  });

  const PAGE_TITLE_MAP = {
    about: "Giới thiệu",
    parking: "Bãi đỗ",
    sensors: "Cảm biến",
    control: "Điều khiển",
    safety: "An toàn",
    history: "Lịch sử",
    simulate: "Mô phỏng",
  };

  document.querySelectorAll(".nav-tab[data-page], .drawer-item[data-page]").forEach((tab) => {
    const active = tab.dataset.page === target;
    tab.classList.toggle("is-active", active);
    if (active) {
      tab.setAttribute("aria-current", "page");
      if (tab.classList.contains("nav-tab")) {
        centerSelectedElement(tab, { scrollViewport: false, inline: "center", block: "nearest", smooth: true });
      }
    } else {
      tab.removeAttribute("aria-current");
    }
  });

  if ($("mobile-cur-page")) {
    $("mobile-cur-page").textContent = PAGE_TITLE_MAP[target] || "Bãi đỗ";
  }
  closeMobileDrawer();

  if (target === "history") {
    loadUserChargingHistory(false);
    renderUserHistoryPage();
  }

  if (target === "parking" || target === "sensors" || target === "safety") {
    requestAnimationFrame(() => {
      drawVisibleCanvases();
      if (target === "parking") scrollBayCarouselTo(appState.selectedIdx, false);
    });
  }
}

function openMobileDrawer() {
  const drawer = $("mobile-drawer");
  const backdrop = $("mobile-drawer-backdrop");
  const btn = $("btn-mobile-menu");
  if (!drawer || !backdrop) return;
  drawer.classList.add("is-open");
  backdrop.classList.add("is-open");
  drawer.setAttribute("aria-hidden", "false");
  backdrop.setAttribute("aria-hidden", "false");
  if (btn) btn.setAttribute("aria-expanded", "true");
}

function closeMobileDrawer() {
  const drawer = $("mobile-drawer");
  const backdrop = $("mobile-drawer-backdrop");
  const btn = $("btn-mobile-menu");
  if (!drawer || !backdrop) return;
  drawer.classList.remove("is-open");
  backdrop.classList.remove("is-open");
  drawer.setAttribute("aria-hidden", "true");
  backdrop.setAttribute("aria-hidden", "true");
  if (btn) btn.setAttribute("aria-expanded", "false");
}

let bayScrollLockUntil = 0;

function centerSelectedElement(el, opts = {}) {
  if (!el) return;
  const behavior = appState.reducedMotion || opts.smooth === false ? "auto" : "smooth";

  // 1. Trượt mục được chọn vào chính giữa thanh cuộn ngang gần nhất bằng getBoundingClientRect (chuẩn 0px bất kể offsetParent)
  const hParent = opts.skipHorizontal
    ? null
    : opts.scrollContainer ||
      (typeof el.closest === "function"
        ? el.closest(".nav-tabs, #bays-grid, .bays-parallel, .seg-group, .sensor-grid, .sim-preview-grid, .uh-slot-stats-grid, #mobile-bay-nums")
        : null);
  if (hParent && hParent.scrollWidth > hParent.clientWidth + 6) {
    const pRect = hParent.getBoundingClientRect();
    const eRect = el.getBoundingClientRect();
    const nextLeft = hParent.scrollLeft + (eRect.left - pRect.left) - (pRect.width - eRect.width) / 2;
    const clampedLeft = Math.max(0, Math.min(hParent.scrollWidth - hParent.clientWidth, nextLeft));
    hParent.scrollTo({ left: clampedLeft, behavior });
  }

  // 2. Trượt mục được chọn ra chính giữa khung nhìn dọc (window.scrollTo tách biệt để không xung đột cuộn ngang)
  if (opts.scrollViewport !== false && typeof window.scrollTo === "function") {
    const rect = el.getBoundingClientRect();
    const topbarH = document.querySelector(".topbar")?.getBoundingClientRect()?.height || 58;
    const availH = Math.max(120, window.innerHeight - topbarH);
    const targetTop = Math.max(
      0,
      window.scrollY + rect.top - topbarH - (availH - rect.height) / 2
    );
    window.scrollTo({ top: targetTop, behavior });
  }
}

function scrollBayCarouselTo(idx, smooth = true) {
  const grid = $("bays-grid");
  const card = bayCardRefs[idx]?.btn || (grid ? grid.children[idx] : null);
  const behavior = smooth && !appState.reducedMotion ? "smooth" : "auto";
  if (grid && card && grid.scrollWidth > grid.clientWidth + 10) {
    bayScrollLockUntil = Date.now() + 450;
    const gRect = grid.getBoundingClientRect();
    const cRect = card.getBoundingClientRect();
    const targetLeft = Math.max(
      0,
      Math.min(
        grid.scrollWidth - grid.clientWidth,
        grid.scrollLeft + (cRect.left - gRect.left) - (gRect.width - cRect.width) / 2
      )
    );
    // Tạm tắt scroll-snap-stop khi nhảy vượt qua nhiều ô để tới thẳng chính giữa ô đích
    grid.scrollTo({ left: targetLeft, behavior });
  }
  const numBtn = document.querySelector(`#mobile-bay-nums .bay-num-btn[data-bay-idx="${idx}"]`);
  if (numBtn) {
    centerSelectedElement(numBtn, { scrollViewport: false, smooth });
  }
}

function isSingleBayLockMode() {
  return !isAdminUser();
}

const CLAIMED_BAY_SESSION_KEY = "sepcs_claimed_bay_v1";

function saveClaimedBay() {
  try {
    if (appState.claimedBayIdx === null) {
      window.sessionStorage.removeItem(CLAIMED_BAY_SESSION_KEY);
      return;
    }
    const slot = appState.parking?.slots?.[appState.claimedBayIdx];
    window.sessionStorage.setItem(
      CLAIMED_BAY_SESSION_KEY,
      JSON.stringify({
        idx: appState.claimedBayIdx,
        slotId: slot?.id || "",
        chargeStarted: Boolean(appState.claimedChargeStarted),
      })
    );
  } catch (_) {}
}

function clearSavedClaimedBay() {
  try {
    window.sessionStorage.removeItem(CLAIMED_BAY_SESSION_KEY);
  } catch (_) {}
}

function restoreClaimedBay() {
  if (!isSingleBayLockMode()) return;
  try {
    const raw = window.sessionStorage.getItem(CLAIMED_BAY_SESSION_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (!Array.isArray(appState.parking?.slots) || !appState.parking.slots.length) {
      return;
    }
    const idx = Number(saved?.idx);
    const slot = appState.parking.slots[idx];
    if (!slot || (saved.slotId && slot.id !== saved.slotId)) {
      clearSavedClaimedBay();
      return;
    }
    // Nếu từng bắt đầu sạc mà nay xe đã rời ô -> tự giải phóng
    if (saved.chargeStarted && slot.occupancy === "EMPTY") {
      clearSavedClaimedBay();
      return;
    }
    appState.claimedBayIdx = idx;
    appState.claimedChargeStarted = Boolean(saved.chargeStarted || slot.occupancy === "CHARGING");
    appState.selectedIdx = idx;
  } catch (_) {
    clearSavedClaimedBay();
  }
}

function isBayChargeLocked() {
  if (!isSingleBayLockMode() || appState.claimedBayIdx === null) return false;
  const slot = appState.parking?.slots?.[appState.claimedBayIdx];
  return Boolean(appState.claimedChargeStarted || (slot && slot.occupancy === "CHARGING"));
}

function isBayLockedOut(idx) {
  if (!isSingleBayLockMode()) return false;
  // Ô chính người dùng đang chọn luôn mở
  if (appState.claimedBayIdx === idx) return false;
  // Đã tiến hành sạc -> khóa cứng toàn bộ 3 ô còn lại (kể cả ô trống) tới khi xe rời ô
  if (appState.claimedBayIdx !== null && isBayChargeLocked()) return true;
  // Guest & User TUYỆT ĐỐI KHÔNG được chọn ô đã có xe (PARKED / CHARGING / UNDER_REPAIR / RESERVED) — chỉ được chọn ô TRỐNG (EMPTY)!
  const target = appState.parking?.slots?.[idx];
  return Boolean(!target || target.occupancy !== "EMPTY");
}

function isBayDetailVisible() {
  return isAdminUser() || appState.claimedBayIdx !== null;
}

function releaseClaimedBay() {
  if (!isSingleBayLockMode() || appState.claimedBayIdx === null) return;
  const slot = appState.parking?.slots?.[appState.claimedBayIdx];
  if (isBayChargeLocked()) {
    showToast(
      `Ô ${slot?.id || ""} đã tiến hành sạc — chỉ có thể thoát sau khi xe rời khỏi ô`,
      "warn"
    );
    return;
  }
  appState.claimedBayIdx = null;
  appState.claimedChargeStarted = false;
  appState.lastClaimedTapAt = 0;
  clearSavedClaimedBay();
  appState.lastActionSig = "";
  render();
  showToast("Đã thoát ô hiện tại — bạn có thể chọn ô sạc khác");
}

function selectBayIndex(idx, scrollCarousel = true, fromUserClick = false) {
  const slots = appState.parking?.slots || [];
  if (!slots.length) return;
  const next = Math.max(0, Math.min(slots.length - 1, Number(idx) || 0));
  if (isBayLockedOut(next)) {
    if (fromUserClick) {
      const blk = slots[next];
      if (appState.claimedBayIdx !== null && isBayChargeLocked()) {
        showToast("Ô hiện tại đang/đã tiến hành sạc — không thể chuyển sang ô khác cho tới khi xe rời ô", "warn");
      } else if (blk && blk.occupancy !== "EMPTY") {
        showToast(`Ô ${blk.id} đã có xe — chỉ có thể chọn ô đang trống`, "warn");
      }
    }
    if (!scrollCarousel && appState.claimedBayIdx !== null) {
      scrollBayCarouselTo(appState.claimedBayIdx, true);
    }
    return;
  }

  const wasHidden = !isBayDetailVisible();
  if (isSingleBayLockMode() && fromUserClick) {
    // Bấm vào chính ô đang chọn: bấm 2 lần (< 650ms) để thoát ô hiện tại (nếu chưa tiến hành sạc)
    if (appState.claimedBayIdx === next) {
      if (isBayChargeLocked()) {
        const curSlot = slots[next];
        showToast(
          `Ô ${curSlot?.id || ""} đã tiến hành sạc — không thể thoát cho tới khi xe rời khỏi ô`,
          "warn"
        );
        return;
      }
      const now = Date.now();
      if (now - Number(appState.lastClaimedTapAt || 0) <= 650) {
        appState.lastClaimedTapAt = 0;
        releaseClaimedBay();
      } else {
        appState.lastClaimedTapAt = now;
        const curSlot = slots[next];
        showToast(`Bấm thêm 1 lần nữa vào ${curSlot?.id || "ô này"} để thoát và chọn ô khác`);
      }
      return;
    }

    // Chỉ chấp nhận chọn 1 ô CHƯA CÓ XE (EMPTY)
    const targetSlot = slots[next];
    if (!targetSlot || targetSlot.occupancy !== "EMPTY") {
      showToast(`Ô ${targetSlot?.id || ""} đã có xe — chỉ có thể chọn ô đang trống`, "warn");
      return;
    }
    appState.claimedBayIdx = next;
    appState.claimedChargeStarted = false;
    appState.lastClaimedTapAt = 0;
    saveClaimedBay();
  }

  appState.selectedIdx = isSingleBayLockMode() && appState.claimedBayIdx !== null ? appState.claimedBayIdx : next;
  const slot = slots[appState.selectedIdx];
  if (slot && [80, 90, 100].includes(slot.targetSoc)) {
    appState.selectedTargetSoc = slot.targetSoc;
  }
  appState.lastActionSig = "";
  render();
  if (scrollCarousel) scrollBayCarouselTo(appState.selectedIdx, true);
  if (fromUserClick) {
    const selectedCard = bayCardRefs[appState.selectedIdx]?.btn;
    if (selectedCard) {
      requestAnimationFrame(() => {
        centerSelectedElement(selectedCard, {
          skipHorizontal: Boolean(scrollCarousel),
          scrollViewport: true,
          smooth: true,
        });
      });
    }
  }
  if (wasHidden && isBayDetailVisible()) {
    requestAnimationFrame(() => drawVisibleCanvases());
  }
}
