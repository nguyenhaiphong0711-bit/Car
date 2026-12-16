import React from "react";
import StationParking from "../components/StationParking";
import Parking from "./Parking";
import { useDeviceState } from "../hooks/useDeviceState";
import { useSession } from "../hooks/useSession";
export default function Dashboard() {
  const session = useSession(),
    device = useDeviceState();
  return session ? (
    <Parking />
  ) : (
    <StationParking device={device} error={device.error} />
  );
}
