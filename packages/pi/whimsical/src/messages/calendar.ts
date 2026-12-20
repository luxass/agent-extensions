const holidays = new Map([
  ["1-1", "Happy New Year! Fresh calendar, same keyboard..."],
  ["2-14", "Sending a valentine to the maintainer..."],
  ["2-29", "Putting the extra day to good use..."],
  ["3-14", "Happy Pi Day! Saving you a slice..."],
  ["4-1", "Checking the calendar before trusting the changelog..."],
  ["5-25", "Remembering where I left my towel..."],
  ["10-31", "Looking for ghosts in the dependency tree..."],
  ["12-31", "Putting a bookmark in this year..."],
]);

export function greeting(date: Date, christmas: boolean, starWars: boolean): string | undefined {
  const month = date.getMonth() + 1;
  const day = date.getDate();
  if (starWars && month === 5 && day === 4) return "May the fourth be with you!";
  if (christmas && month === 12 && day === 24) return "Waiting for the Christmas commit...";
  if (christmas && month === 12 && day === 25) return "Merry Christmas!";
  const holiday = holidays.get(`${month}-${day}`);
  if (holiday) return holiday;
  const programmersDay = new Date(date.getFullYear(), 0, 256);
  if (month === 9 && day === programmersDay.getDate()) {
    return "Happy Programmer's Day! Day 256 and counting...";
  }
  if (day === 13 && date.getDay() === 5) return "Friday the 13th. Keeping a lucky duck nearby...";
  if (month === 12) return "Happy holidays!";
  return undefined;
}

export function seasonalMessages(date: Date, christmas: boolean): string[] {
  const month = date.getMonth() + 1;
  const messages = [];
  if (month === 12) {
    messages.push(
      "Finding a bookmark for the last chapter of the year...",
      "Counting down the last builds of the year...",
    );
    if (christmas)
      messages.push(
        "Wrapping promises...",
        "Checking the dependency list twice...",
        "Decorating the syntax tree...",
      );
  } else if (month === 10) {
    messages.push("Investigating a haunted cache...", "Carving a tiny lambda into a pumpkin...");
  } else if (month === 1) {
    messages.push("Getting used to typing the new year...");
  }
  return messages;
}

export function timeMessages(date: Date): string[] {
  const hour = date.getHours();
  const messages = [];
  if (hour === 11 && date.getMinutes() === 11) return ["Making a wish..."];
  if (hour === 13 && date.getMinutes() === 37) return ["Dusting off the leetspeak dictionary..."];
  if (hour === 0 && date.getMinutes() === 0) return ["Turning the page at midnight..."];
  if (hour < 5)
    messages.push("Keeping the cron jobs company...", "Working by the light of the cursor...");
  else if (hour < 9)
    messages.push("Grinding beans for the build...", "Waking the keyboard up gently...");
  else if (hour < 12)
    messages.push("Warming up the compiler...", "Making room on the morning agenda...");
  else if (hour === 12)
    messages.push("Compiling a lunch order...", "Splitting a sandwich into bytes...");
  else if (hour < 17)
    messages.push("Taking the afternoon shift...", "Putting the kettle on for the next turn...");
  else if (hour < 22)
    messages.push("Taking an evening side quest...", "Lighting the lantern by the lake...");
  else messages.push("Just one more commit...", "Switching the spellbook to dark mode...");
  if (date.getDay() === 5 && hour >= 12) messages.push("Reading the Friday deployment policy...");
  return messages;
}
