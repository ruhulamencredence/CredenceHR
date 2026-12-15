// Delay / Extreme delay per login and date, for the Monthly Attendance
// Report's In/Out Times grid (AttendanceRoutes.ts). The rule lives with
// payroll (PayrollRoutes.ts computeLateDatesByEmployee, salary month by
// salary month with each month's late policy), which registers itself here
// at startup so both use the same numbers.
export type LateMarks = Map<number, Map<string, "delay" | "extreme">>;
type Provider = (userIds: number[], from: string, to: string) => Promise<LateMarks>;

let provider: Provider | null = null;

export function setLateMarksProvider(p: Provider): void {
  provider = p;
}

export async function lateMarksFor(userIds: number[], from: string, to: string): Promise<LateMarks> {
  if (!provider || !userIds.length || from > to) return new Map();
  return provider(userIds, from, to);
}
