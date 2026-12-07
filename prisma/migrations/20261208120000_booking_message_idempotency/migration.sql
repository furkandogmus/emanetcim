-- Mesaj gonderiminin tekrar-deneme anahtari. Bos kolon + benzersiz indeks: mevcut satirlar NULL kalir.
ALTER TABLE "BookingMessage" ADD COLUMN "idempotencyKey" TEXT;

CREATE UNIQUE INDEX "BookingMessage_senderId_idempotencyKey_key" ON "BookingMessage"("senderId", "idempotencyKey");
