import { daysInMonth, isTradingDay } from '../public/js/domain/trading-calendar.mjs';

export function nextDue(day, today) {
  const [year, month] = today.split('-').map(Number);
  // Last month's scheduled day may roll into this month's first session.
  for (const m of [month - 1, month, month + 1]) {
    const date = new Date(Date.UTC(year, m - 1, Math.min(day, daysInMonth(year, m))));
    while (!isTradingDay(date.toISOString().slice(0, 10))) date.setUTCDate(date.getUTCDate() + 1);
    const due = date.toISOString().slice(0, 10);
    if (due >= today) return due;
  }
}
