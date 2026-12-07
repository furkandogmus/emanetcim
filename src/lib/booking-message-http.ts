import type { BookingMessageFailure } from "@/services/BookingMessageService";

/**
 * Servis hata kodu -> HTTP durum (mobil uclar). Bayrak kapaliyken 404: uc yokmus gibi,
 * govdede `feature_disabled` (istemci girisi gizler).
 */
export const BOOKING_MESSAGE_ERROR_STATUS: Record<BookingMessageFailure, number> = {
  feature_disabled: 404,
  not_found: 404,
  forbidden: 403,
  no_thread: 409,
  read_only: 409,
  blocked: 409,
  rate_limited: 429,
  empty: 400,
  too_long: 400,
  invalid_reason: 400,
  invalid_data: 400,
  idempotency_conflict: 409,
};
