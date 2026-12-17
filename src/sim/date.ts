const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export interface GameDate {
  day: number;
  monthIndex: number;
  year: number;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function dateFromDay(dayIndex: number, startYear: number): GameDate {
  let year = startYear;
  let remaining = Math.max(0, Math.floor(dayIndex));
  for (;;) {
    const days = isLeapYear(year) ? 366 : 365;
    if (remaining < days) break;
    remaining -= days;
    year++;
  }
  let monthIndex = 0;
  for (;;) {
    const dim = MONTH_DAYS[monthIndex] + (monthIndex === 1 && isLeapYear(year) ? 1 : 0);
    if (remaining < dim) break;
    remaining -= dim;
    monthIndex++;
  }
  return { day: remaining + 1, monthIndex, year };
}

export function formatDate(dayIndex: number, startYear: number): string {
  const d = dateFromDay(dayIndex, startYear);
  return `${d.day} ${MONTH_NAMES[d.monthIndex]} ${d.year}`;
}
