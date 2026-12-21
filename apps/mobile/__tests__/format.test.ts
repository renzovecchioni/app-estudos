import { formatDuration } from "@/lib/format";

test.each([
  [0, "0 min"],
  [59, "0 min"],
  [60, "1 min"],
  [3599, "59 min"],
  [3600, "1 h 00 min"],
  [3720, "1 h 02 min"],
  [36000 + 59 * 60, "10 h 59 min"],
])("formatDuration(%d) = %s", (seconds, expected) => {
  expect(formatDuration(seconds)).toBe(expected);
});
