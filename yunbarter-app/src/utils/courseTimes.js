import catalog from '../../../shared/catalog.json' with { type: 'json' };

export const courseSlots = catalog.slots;

const weekdays = {
  Mon: '星期一', Tue: '星期二', Wed: '星期三', Thu: '星期四',
  Fri: '星期五', Sat: '星期六', Sun: '星期日',
};

export function formatCourseTime(timeKey) {
  if (!timeKey) return '';

  const [date, slot] = timeKey.split('|');
  if (date && slot) {
    return `${date} ${Object.hasOwn(courseSlots, slot) ? courseSlots[slot].label : slot}`;
  }

  // Older listings used a weekday code instead of a date.
  const [day, weekdaySlot] = timeKey.split('-');
  if (Object.hasOwn(weekdays, day) && Object.hasOwn(courseSlots, weekdaySlot)) {
    return `${weekdays[day]} ${courseSlots[weekdaySlot].label}`;
  }
  return timeKey;
}
