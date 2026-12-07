import { useEffect, useRef, useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router, useIsFocused } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { Avatar } from "@/components/Avatar";
import { SealedBag } from "@/components/Illustrations";
import { ShopSwitcher } from "@/components/ShopSwitcher";
import { BookingRow } from "@/components/BookingRow";
import { LoadMoreFooter } from "@/components/LoadMoreFooter";
import { PartnerPulseCard } from "@/components/PartnerPulseCard";
import { PartnerUnreadMessages } from "@/components/PartnerUnreadMessages";
import { ShopSetupCard } from "@/components/ShopSetupCard";
import { Segmented } from "@/components/Segmented";
import { RowSkeleton } from "@/components/RowSkeleton";
import { AppText, Banner, Button, CenterMessage } from "@/components/ui";
import { Input } from "@/components/Field";
import { refineServerSearch, searchBookings } from "@/lib/booking-search";
import { useAuth } from "@/lib/auth";
import { errorMessage } from "@/lib/errors";
import { flattenPages, mergeUniqueById } from "@/lib/paging";
import {
  isActiveBooking,
  usePartnerBookingSearch,
  usePartnerBookings,
  usePartnerDashboard,
  usePartnerMessaging,
  usePartnerOlderBookings,
} from "@/lib/queries";
import { wallInstant, wallParts } from "@/lib/time";
import type { PartnerBooking } from "@/lib/types";
import { colors, space } from "@/theme/tokens";
import { isBlockingError } from "@/lib/query-view";
import { StaleQueryBanner } from "@/components/StaleQueryBanner";

type Tab = "today" | "upcoming" | "past";

function bucket(b: PartnerBooking): Tab {
  // Gelmeyen misafir (alma saati gecmis, hic teslim alinmamis) de gecmis sayilir.
  if (!isActiveBooking(b)) return "past";
  const start = new Date(b.checkInTime);
  const p = wallParts(new Date());
  const endOfToday = wallInstant(p.year, p.month, p.day + 1);
  // Valizi dukkanda olan (CHECKED_IN) misafir her zaman "bugun"un isi.
  return b.status === "CHECKED_IN" || start < endOfToday ? "today" : "upcoming";
}

export default function PartnerBookingsScreen() {
  const { t } = useTranslation();
  const focused = useIsFocused();
  const query = usePartnerBookings(focused);
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>("today");
  const [search, setSearch] = useState("");
  const { state } = useAuth();
  const user = state.status === "signedIn" ? state.user : null;
  // Gecmis sekmesi eskiden son 100 kayitta sessizce bitiyordu. Dokunulana kadar istek yok.
  const [olderStart, setOlderStart] = useState<string | null>(null);
  const older = usePartnerOlderBookings(olderStart);
  const messaging = usePartnerMessaging(focused);

  function refreshAll() {
    void query.refetch();
    if (olderStart) void older.refetch();
    void queryClient.invalidateQueries({ queryKey: ["partner", "dashboard"] });
  }

  /*
    "Yeni" rozeti: ekran ilk acildiginda gordugu rezervasyonlari hatirlar;
    sonraki yenilemelerde gelen her yeni kayit isaretlenir. Kalici degil --
    gercek bildirim push ile gelecek, bu yalnizca acik ekrandaki esnaf icin.
  */
  const known = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  useEffect(() => {
    const items = query.data?.items;
    if (!items) return;
    if (!known.current) {
      known.current = new Set(items.map((b) => b.id));
      return;
    }
    const added = items.filter((b) => !known.current!.has(b.id)).map((b) => b.id);
    if (added.length) {
      added.forEach((id) => known.current!.add(id));
      setFresh((prev) => new Set([...prev, ...added]));
    }
  }, [query.data]);

  // Cok dukkanli esnafta liste ustteki kartta secili dukkani izler: kart "dukkanda 0 valiz"
  // derken liste baska dukkanin valizini gostermesin.
  const dash = usePartnerDashboard().data;
  const shopFilter = dash && dash.shops.length > 1 ? dash.shop.id : null;
  const allItems = mergeUniqueById(query.data?.items ?? [], flattenPages(older.data, (p) => p.items));
  const inShop = allItems.filter((b) => !shopFilter || b.shopId === shopFilter);
  /*
    Arama sunucuda ve tum tarihlerde: yuklu liste yalnizca aktifler + son 100 gecmisti,
    gecen ayin misafiri bulunamiyordu. Sunucu yaniti gelene kadar yuklu listedeki
    eslesmeler gosterilir. Eski sunucu `q`/`shopId`'yi yok sayar; dukkan ve terim
    suzgeci bu yuzden istemcide de var.
  */
  const searching = search.trim().length > 0;
  const server = usePartnerBookingSearch(search, shopFilter);
  const serverItems =
    server.term && !server.pending && server.query.data
      ? refineServerSearch(
          flattenPages(server.query.data, (p) => p.items),
          server.term,
        ).filter((b) => !shopFilter || b.shopId === shopFilter)
      : null;
  const searchLoading = searching && !!server.term && !serverItems && (server.pending || server.query.isFetching);
  const searchFailed = searching && !!server.term && !serverItems && !server.pending && server.query.isError;
  const items = searching
    ? (serverItems ?? searchBookings(inShop, search)).sort((a, b) => +new Date(b.checkInTime) - +new Date(a.checkInTime))
    : inShop
        .filter((b) => bucket(b) === tab)
        .sort((a, b) =>
          tab === "past"
            ? +new Date(b.checkInTime) - +new Date(a.checkInTime)
            : +new Date(a.checkInTime) - +new Date(b.checkInTime),
        );

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <View style={{ flex: 1, gap: space.sm }}>
          <AppText variant="title">{t("partner.title")}</AppText>
          <ShopSwitcher />
        </View>
        {/* Profil sag ustte: sekme cubugu uc ana ise kaldi (Emanetler, QR, Dukkanim). */}
        {user ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("profile.title")}
            hitSlop={8}
            onPress={() => router.push("/profile")}
            style={{ alignSelf: "flex-start" }}
          >
            <Avatar name={user.name || user.email || "?"} url={user.avatarUrl} size={40} />
          </Pressable>
        ) : null}
      </View>

      {/* Kartlar listenin basliginda: sabit dururken listeye ekranin %15'i kaliyordu
          (2026-11-19, Pixel 8 emulatorde iki kart + sekmeler). Artik sayfa tek parca kayar. */}
      <FlatList
        data={query.isLoading || isBlockingError(query) ? [] : items}
        keyExtractor={(b) => b.id}
        extraData={messaging.unread}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl refreshing={query.isRefetching} onRefresh={refreshAll} tintColor={colors.accent} />
        }
        ListHeaderComponent={
          <View style={{ gap: space.md }}>
            <StaleQueryBanner query={query} />
            <PartnerUnreadMessages unread={messaging.unread} bookings={allItems} />
            <ShopSetupCard />
            <PartnerPulseCard />
            <Button
              variant="secondary"
              title={t("walkIn.open")}
              accessibilityHint={t("walkIn.openHint")}
              onPress={() => router.push("/partner/walk-in")}
            />
            <Input
              accessibilityLabel={t("partner.searchPlaceholder")}
              value={search}
              onChangeText={setSearch}
              placeholder={t("partner.searchPlaceholder")}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              maxLength={60}
            />
            {searching ? (
              <View style={styles.searchHeader}>
                <AppText variant="heading" accessibilityRole="header" style={{ flex: 1 }}>
                  {t("partner.searchResults")}
                </AppText>
                <Button variant="ghost" title={t("common.clear")} onPress={() => setSearch("")} />
              </View>
            ) : (
              <Segmented
                value={tab}
                onChange={setTab}
                options={[
                  { value: "today", label: t("partner.today") },
                  { value: "upcoming", label: t("partner.upcoming") },
                  { value: "past", label: t("partner.past") },
                ]}
              />
            )}
            {searching && !server.term && !server.pending ? (
              <AppText variant="caption">{t("partner.searchMinHint")}</AppText>
            ) : null}
            {searchFailed ? (
              <Banner
                tone="danger"
                body={errorMessage(server.query.error)}
              />
            ) : null}
          </View>
        }
        renderItem={({ item }) => (
          <BookingRow
            booking={item}
            partnerView
            title={item.guestName || t("partner.guest")}
            unread={messaging.unread.get(item.id) ?? 0}
            highlight={fresh.has(item.id) ? t("partner.new") : undefined}
            onPress={() => {
              setFresh((prev) => {
                const next = new Set(prev);
                next.delete(item.id);
                return next;
              });
              router.push(`/partner/${item.id}`);
            }}
          />
        )}
        ListFooterComponent={
          searching ? (
            serverItems && server.query.hasNextPage ? (
              <LoadMoreFooter
                label={t("partner.searchMore")}
                hasMore
                loading={server.query.isFetchingNextPage}
                failed={server.query.isFetchNextPageError}
                onPress={() => void server.query.fetchNextPage()}
              />
            ) : searchLoading && items.length > 0 ? (
              <RowSkeleton />
            ) : null
          ) : tab === "past" && !searching && !query.isLoading && !query.isError ? (
            <LoadMoreFooter
              label={t("partner.olderBookings")}
              hasMore={olderStart ? !older.data || !!older.hasNextPage : !!query.data?.nextCursor}
              loading={older.isFetching}
              failed={older.isError || older.isFetchNextPageError}
              onPress={() => {
                if (!olderStart) setOlderStart(query.data?.nextCursor ?? null);
                else if (older.isError && !older.data) void older.refetch();
                else void older.fetchNextPage();
              }}
            />
          ) : null
        }
        ListEmptyComponent={
          query.isLoading || (searchLoading && items.length === 0) ? (
            <RowSkeleton />
          ) : isBlockingError(query) ? (
            <CenterMessage
              title={errorMessage(query.error)}
              action={<Button variant="secondary" title={t("common.retry")} onPress={() => query.refetch()} />}
            />
          ) : (
            <View style={styles.empty}>
              <CenterMessage art={<SealedBag size={64} />} title={searching ? t("partner.searchNone") : t("partner.empty")} />
            </View>
          )
        }
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space.md,
    padding: space.xl,
    paddingBottom: space.lg,
  },
  list: { paddingHorizontal: space.xl, gap: space.md, paddingBottom: space.xxl },
  empty: { minHeight: 220 },
  searchHeader: { flexDirection: "row", alignItems: "center", gap: space.md },
});
