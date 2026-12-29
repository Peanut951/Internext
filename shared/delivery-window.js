// Internext's published transit ranges start at dispatch. They are not carrier promises.
export const deliveryWindow = (now = new Date()) => {
  const local = new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Sydney", year: "numeric", month: "numeric", day: "numeric",
  }).formatToParts(now);
  const part = type => Number(local.find(p => p.type === type).value);
  const day = new Date(Date.UTC(part("year"), part("month") - 1, part("day")));
  const dates = [];
  const format = new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "short", timeZone: "UTC" });
  while (dates.length < 6) {
    day.setUTCDate(day.getUTCDate() + 1);
    if (day.getUTCDay() % 6 === 0 || ["01-01","01-26","04-25","12-25","12-26"].includes(day.toISOString().slice(5,10))) continue;
    dates.push(format.format(day));
  }
  return { dispatch: dates[0], metro: dates[1] + " to " + dates[3], regional: dates[2] + " to " + dates[5] };
};
