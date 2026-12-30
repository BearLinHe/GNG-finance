export const truckKey = (number: string | null) =>
  (number ?? '').trim().toUpperCase().replace(/^0+(?=\d+$)/, '');

type Route = {
  driverId?: string;
  date: string;
  truck: string | null;
  from?: string | null;
  to?: string | null;
};

function connects(left: Route, right: Route) {
  const stop = left.to?.trim().toUpperCase();
  return left.driverId === right.driverId && left.date === right.date &&
    !!stop && stop === right.from?.trim().toUpperCase();
}

// Input follows PayOps trip order. Only bridge a continuous run bounded by
// two explicit, identical truck numbers. Leave original snapshots untouched.
export function matchedTripTrucks(routes: Route[]) {
  const trucks = routes.map(route => truckKey(route.truck));
  for (let i = 0; i < routes.length; i++) {
    if (trucks[i]) continue;
    const start = i;
    let continuous = start > 0;
    while (i < routes.length && !trucks[i]) {
      continuous = continuous && connects(routes[i - 1], routes[i]);
      i++;
    }
    if (continuous && i < routes.length && trucks[start - 1] === trucks[i] && connects(routes[i - 1], routes[i])) {
      trucks.fill(trucks[i], start, i);
    }
  }
  return trucks;
}
