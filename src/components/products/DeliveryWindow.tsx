import { deliveryWindow } from "../../../shared/delivery-window.js";

export function DeliveryWindow() {
  const dates = deliveryWindow();
  return <div className="mt-2 space-y-1 text-xs leading-5">
    <p className="font-semibold text-foreground">Estimated arrival if dispatched {dates.dispatch}</p>
    <dl className="grid grid-cols-[auto_1fr] gap-x-4">
      <dt>Metro</dt><dd>{dates.metro}</dd>
      <dt>Regional</dt><dd>{dates.regional}</dd>
    </dl>
    <p>Remote locations and public holidays may take longer.</p>
  </div>;
}
