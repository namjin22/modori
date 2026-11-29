/**
 * 팔로우·팔로워 목록은 한 번에 이만큼만 읽고 "더 보기"로 늘린다. 목록 속 사람마다 프로필 사진(한 장 약 9KB)을 같이 읽으므로,
 * 팔로워가 수천 명인 사람의 목록이 수십 MB가 되지 않게 한다.
 */
export const FOLLOW_LIST_STEP = 100;
export const FOLLOW_LIST_MAX = 2000;

/** 주소의 ?n=을 목록 크기로. 숫자가 아니거나 한 단계보다 작으면 한 단계, 상한보다 크면 상한. */
export function readListSize(raw: string | string[] | undefined): number {
  const n = Number(Array.isArray(raw) ? raw[0] : raw);
  if (!Number.isInteger(n) || n < FOLLOW_LIST_STEP) return FOLLOW_LIST_STEP;
  return Math.min(n, FOLLOW_LIST_MAX);
}

/** 한 개 더 읽은 줄에서 보일 줄과 더 있는지를 가른다. */
export function pageOfList<T>(rows: T[], size: number): { rows: T[]; hasMore: boolean } {
  return { rows: rows.slice(0, size), hasMore: rows.length > size && size < FOLLOW_LIST_MAX };
}
