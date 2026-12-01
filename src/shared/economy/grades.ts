/**
 * A shop's grade: one to five stars.
 *
 * Every guest served fills the shop's gauge. Only when the gauge is full may its owner move the shop up a grade,
 * for a fee; the gauge then starts again, longer. Each star above the first makes the place better known (more
 * attraction, so more guests come) and lets its tip jar hold more.
 *
 * The gauge counts sales from the island's settled books. The server remembers the grade, the gauge and where it
 * last read the books.
 */
export const SHOP_GRADES = {
  /** Guests to serve at each grade before the shop may move up: from one star to two, two to three, and so on. */
  need: [40, 150, 400, 1000],
  /** Coins the move costs. */
  cost: [300, 900, 2400, 6000],
  /** Points of attraction each star above the first adds. */
  attraction: 5,
  /** Coins each star above the first adds to what the tip jar holds. */
  tipJar: 40,
} as const;

export const MAX_GRADE = SHOP_GRADES.need.length + 1;

/** Where the books were last read: that island day, and the sales the shop had made on it by then. */
export type GradeMark = { day: number; sales: number };
export type GradeRecord = { grade: number; /** Guests served since the last move up. */ progress: number; mark: GradeMark | null };

export const freshGrade = (): GradeRecord => ({ grade: 1, progress: 0, mark: null });

/** Guests to serve at this grade before moving up, or null at the top. */
export const gradeNeed = (grade: number): number | null => SHOP_GRADES.need[grade - 1] ?? null;
/** Coins the next move up costs, or null at the top. */
export const gradeCost = (grade: number): number | null => SHOP_GRADES.cost[grade - 1] ?? null;
export const gradeAttraction = (grade: number): number => SHOP_GRADES.attraction * Math.max(0, Math.min(MAX_GRADE, grade) - 1);

/** Sales made since the mark, as far as today's and yesterday's books show them. */
export const salesSince = (mark: GradeMark | null, day: number, today: number, yesterday: number): number =>
  Math.max(0, !mark || mark.day < day - 1 || mark.day > day ? yesterday + today
    : mark.day === day ? today - mark.sales
    : Math.max(0, yesterday - mark.sales) + today);

/** The record after reading the books again. At the top grade there is nothing left to fill. */
export const countSales = (record: GradeRecord, day: number, today: number, yesterday: number): GradeRecord => {
  const need = gradeNeed(record.grade);
  const progress = need === null ? 0 : record.progress + salesSince(record.mark, day, today, yesterday);
  return { grade: record.grade, progress, mark: { day, sales: today } };
};

export const mayMoveUp = (record: GradeRecord): boolean => {
  const need = gradeNeed(record.grade);
  return need !== null && record.progress >= need;
};

/** The record after moving up: one more star and an empty gauge. */
export const movedUp = (record: GradeRecord): GradeRecord => ({ grade: Math.min(MAX_GRADE, record.grade + 1), progress: 0, mark: record.mark });
