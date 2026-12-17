export function commandMatches(command, payload) {
  if (!payload) return false;
  if (command.slotId) {
    const slot = payload.slots?.find((s) => s.id === command.slotId);
    return (
      !!slot &&
      (command.pillarState === "STOP"
        ? slot.chargePower === 0
        : slot.status === "CHARGING" && slot.chargePower > 0)
    );
  }
  if (command.gate) return payload.actuators?.gate === command.gate;
  if (command.buzzer) return payload.actuators?.buzzer === command.buzzer;
  if (command.fanLevel !== undefined)
    return payload.actuators?.fanLevel === command.fanLevel;
  if (command.action === "emergency") return payload.latched === true;
  if (command.action === "reset")
    return payload.latched === false && payload.state === "STOPPED";
  if (command.action === "arm")
    return (
      payload.latched === false && ["NORMAL", "WARNING"].includes(payload.state)
    );
  return false;
}
