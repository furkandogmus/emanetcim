-- Rezervasyon basina misafir <-> dukkan mesajlasmasi. Yalnizca yeni tablolar; mevcut tabloya dokunulmaz.

-- CreateEnum
CREATE TYPE "BookingMessageSenderRole" AS ENUM ('GUEST', 'PARTNER', 'ADMIN');

-- CreateEnum
CREATE TYPE "BookingMessageBlockSide" AS ENUM ('GUEST', 'SHOP');

-- CreateTable
CREATE TABLE "BookingThread" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastMessageAt" TIMESTAMP(3),

    CONSTRAINT "BookingThread_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BookingMessage" (
    "id" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "senderId" TEXT,
    "senderRole" "BookingMessageSenderRole" NOT NULL,
    "body" TEXT NOT NULL,
    "sourceLang" TEXT NOT NULL,
    "sourceLangDetected" BOOLEAN NOT NULL DEFAULT false,
    "hiddenAt" TIMESTAMP(3),
    "hiddenById" TEXT,
    "hiddenReason" TEXT,
    "openReportCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BookingMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BookingMessageTranslation" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "targetLang" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "chars" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BookingMessageTranslation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BookingThreadParticipant" (
    "id" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lastReadAt" TIMESTAMP(3),
    "locale" TEXT,
    "lastEmailedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BookingThreadParticipant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BookingMessageReport" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "reason" "ReviewReportReason" NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "BookingMessageReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BookingMessageBlock" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "guestId" TEXT NOT NULL,
    "side" "BookingMessageBlockSide" NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BookingMessageBlock_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BookingThread_bookingId_key" ON "BookingThread"("bookingId");

-- CreateIndex
CREATE INDEX "BookingThread_lastMessageAt_idx" ON "BookingThread"("lastMessageAt");

-- CreateIndex
CREATE INDEX "BookingMessage_threadId_createdAt_idx" ON "BookingMessage"("threadId", "createdAt");

-- CreateIndex
CREATE INDEX "BookingMessage_openReportCount_createdAt_idx" ON "BookingMessage"("openReportCount", "createdAt");

-- CreateIndex
CREATE INDEX "BookingMessageTranslation_createdAt_idx" ON "BookingMessageTranslation"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "BookingMessageTranslation_messageId_targetLang_key" ON "BookingMessageTranslation"("messageId", "targetLang");

-- CreateIndex
CREATE INDEX "BookingThreadParticipant_userId_idx" ON "BookingThreadParticipant"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "BookingThreadParticipant_threadId_userId_key" ON "BookingThreadParticipant"("threadId", "userId");

-- CreateIndex
CREATE INDEX "BookingMessageReport_resolvedAt_createdAt_idx" ON "BookingMessageReport"("resolvedAt", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "BookingMessageReport_messageId_userId_key" ON "BookingMessageReport"("messageId", "userId");

-- CreateIndex
CREATE INDEX "BookingMessageBlock_guestId_idx" ON "BookingMessageBlock"("guestId");

-- CreateIndex
CREATE UNIQUE INDEX "BookingMessageBlock_shopId_guestId_side_key" ON "BookingMessageBlock"("shopId", "guestId", "side");

-- AddForeignKey
ALTER TABLE "BookingThread" ADD CONSTRAINT "BookingThread_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookingMessage" ADD CONSTRAINT "BookingMessage_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "BookingThread"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookingMessage" ADD CONSTRAINT "BookingMessage_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookingMessageTranslation" ADD CONSTRAINT "BookingMessageTranslation_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "BookingMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookingThreadParticipant" ADD CONSTRAINT "BookingThreadParticipant_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "BookingThread"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookingThreadParticipant" ADD CONSTRAINT "BookingThreadParticipant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookingMessageReport" ADD CONSTRAINT "BookingMessageReport_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "BookingMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookingMessageReport" ADD CONSTRAINT "BookingMessageReport_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookingMessageBlock" ADD CONSTRAINT "BookingMessageBlock_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookingMessageBlock" ADD CONSTRAINT "BookingMessageBlock_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

