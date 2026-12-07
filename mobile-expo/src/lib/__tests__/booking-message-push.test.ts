/**
 * Mesaj bildirimi `audience`a gore acilir, role gore degil: dukkan personelinin rolu GUEST
 * ve role gore yonlendirme ona misafir ekranini acardi (PR #259 push sozlesmesi).
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

import { bookingMessageTarget, openFromNotification } from "@/lib/push";

jest.mock("expo-secure-store", () => ({}));
jest.mock("expo-router", () => ({ router: { push: jest.fn() } }));
jest.mock("expo-notifications", () => ({ setNotificationHandler: jest.fn() }));
jest.mock("expo-constants", () => ({ expoConfig: {} }));

const { router } = jest.requireMock<{ router: { push: jest.Mock } }>("expo-router");
const BOOKING = "3f2b8c1e-9a4d-4e2f-8b1a-0c9d7e6f5a41";
const response = (data: Record<string, unknown>) => ({ notification: { request: { content: { data } } } }) as never;
const message = (audience: string, bookingId: unknown = BOOKING) => ({ kind: "booking_message", audience, bookingId });

describe("booking_message push routing", () => {
  beforeEach(() => {
    router.push.mockClear();
  });

  it("guest audience opens the guest chat", () => {
    openFromNotification(response(message("guest")), "GUEST");
    expect(router.push).toHaveBeenCalledWith({ pathname: "/bookings/chat", params: { id: BOOKING } });
  });

  it("partner audience opens the partner chat for a shop owner", () => {
    openFromNotification(response(message("partner")), "PARTNER");
    expect(router.push).toHaveBeenCalledWith({ pathname: "/partner/chat", params: { id: BOOKING } });
  });

  it("partner audience opens the partner chat for staff, whose role is GUEST", () => {
    openFromNotification(response(message("partner")), "GUEST");
    expect(router.push).toHaveBeenCalledWith({ pathname: "/partner/chat", params: { id: BOOKING } });
  });

  it("does not fall back to the booking screen by role", () => {
    openFromNotification(response(message("guest")), "PARTNER");
    expect(router.push).not.toHaveBeenCalled();
  });

  it("rejects unknown audiences, non-uuid ids and signed-out users", () => {
    expect(bookingMessageTarget(message("admin"), "ADMIN")).toBeNull();
    expect(bookingMessageTarget(message("guest", "../partner/x"), "GUEST")).toBeNull();
    expect(bookingMessageTarget(message("guest"), null)).toBeNull();
  });

  it("keeps the existing role routing for other kinds", () => {
    openFromNotification(response({ bookingId: "b1" }), "PARTNER");
    expect(router.push).toHaveBeenCalledWith("/partner/b1");
  });
});
