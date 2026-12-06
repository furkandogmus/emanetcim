import { getTranslations, setRequestLocale } from "next-intl/server";
import { getPaymentCopyMode, paymentCopyKey } from "@/lib/payment-copy";
import { ChevronRight, ShieldCheck } from "lucide-react";
import { Link } from "@/i18n/routing";
import { buildFaqPageJsonLd } from "@/lib/faq-json-ld";
import type { Metadata } from "next";
import { alternatesForPath } from "@/lib/seo-alternates";
import { getGuestStaticSeo } from "@/lib/guest-static-seo";
import { getSiteBaseUrl } from "@/lib/site-urls";
import { socialMetadata } from "@/lib/social-metadata";
import { serializeJsonLd } from "@/lib/json-ld-script";
import { isInsuranceEnabled } from "@/lib/commerce-context";
import { getPricingRulesForStaticRender } from "@/lib/platform-settings";

/** Güvence ayarı admin panelden değişir; insurance sayfasıyla aynı süre. */
export const revalidate = 120;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const { title, description } = getGuestStaticSeo(locale, "faq");
  const base = getSiteBaseUrl();
  return {
    title,
    description,
    alternates: alternatesForPath(locale, "/faq"),
    ...socialMetadata({
      url: `${base}/${locale}/faq`,
      title,
      description,
    }),
  };
}

export default async function FaqPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations("FAQ");

  /**
   * a2 (iptal/iade) ve a3 (ödeme yöntemi) aktif ödeme sağlayıcısına göre seçilir.
   *
   * Bu iki cevap, sağlayıcı entegre değilken "kartınıza iade edilir" ve
   * "Visa/Mastercard ile online ödeme alınır, nakit kabul edilmez" diyordu —
   * ikisi de yanlıştı ve JSON-LD ile Google'a da bu şekilde veriliyordu.
   * Artık `PAYMENT_PROVIDER` ne diyorsa metin onu söyler.
   */
  const paymentCopy = getPaymentCopyMode();
  /*
    Güvence kapalıyken a1 "10.000 TL'ye kadar güvence geçerlidir" diyor, q5 de
    ödemedeki güvence satırını anlatıyordu; ikisi de karşılıksızdı (2026-12-06).
    a8 ("yalnızca online kart") ödeme dükkandayken yanlıştı, a2/a3 gibi moda bağlandı.
  */
  const insuranceEnabled = isInsuranceEnabled(await getPricingRulesForStaticRender());
  const guestFaqIds = insuranceEnabled
    ? ([1, 2, 3, 4, 5, 6, 7, 8] as const)
    : ([1, 2, 3, 4, 6, 7, 8] as const);
  const answerKey = (idx: number): string => {
    if (idx === 2 || idx === 3 || idx === 8) return paymentCopyKey(`a${idx}`, paymentCopy);
    if (idx === 1 && !insuranceEnabled) return "a1NoInsurance";
    return `a${idx}`;
  };
  const faqItems = guestFaqIds.map((idx) => ({
    question: t(`q${idx}` as "q1"),
    answer: t(answerKey(idx) as "a1"),
  }));
  const faqJsonLd = buildFaqPageJsonLd(faqItems);

  return (
    <div className="min-h-screen bg-gray-50/50">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(faqJsonLd) }}
      />
      <header className="py-24 px-6 bg-white border-b border-gray-100 text-center">
        <h1 className="text-5xl font-black text-gray-900 tracking-tighter mb-4">
          {t("title")}
        </h1>
        <p className="text-gray-400 font-bold text-lg max-w-xl mx-auto">
          {t("subtitle")}
        </p>
      </header>

      <div className="max-w-4xl mx-auto py-20 px-6">
        {/* Categories */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-12 mb-20">
          <section>
            <h2 className="text-xs font-black text-orange-600 uppercase tracking-[0.3em] mb-8">
              {t("guestTitle")}
            </h2>
            <div className="flex flex-col gap-4">
              {/*
                Ekranda gösterilen metin ile JSON-LD'ye verilen metin AYNI kaynaktan
                (`faqItems`) geliyor. Eskiden ikisi ayrı ayrı `t(\`a${idx}\`)` çağırıyordu;
                ödeme metni koşullu hale gelince bu, Google'a bir cevabı, kullanıcıya
                başkasını göstermek demek olurdu.
              */}
              {faqItems.map((item, i) => (
                <details key={guestFaqIds[i]} className="group bg-white rounded-3xl border border-gray-100 shadow-sm hover:shadow-md transition-all overflow-hidden">
                  <summary className="flex items-center justify-between p-6 cursor-pointer list-none">
                    <span className="font-bold text-gray-900 group-open:text-orange-600 transition-colors pr-4">
                      {item.question}
                    </span>
                    <ChevronRight size={18} className="text-gray-300 group-open:rotate-90 transition-transform" />
                  </summary>
                  <div className="px-6 pb-6 text-sm text-gray-500 font-medium leading-relaxed">
                    {item.answer}
                  </div>
                </details>
              ))}
            </div>
          </section>

          <section>
            <h2 className="text-xs font-black text-blue-600 uppercase tracking-[0.3em] mb-8">
              {t("partnerTitle")}
            </h2>
            <div className="p-8 bg-blue-50 rounded-4xl border border-blue-100 flex flex-col items-center text-center gap-6 md:sticky md:top-8">
              <div className="w-16 h-16 bg-white rounded-2xl flex items-center justify-center text-blue-600 shadow-sm">
                <ShieldCheck size={32} />
              </div>
              <h3 className="text-xl font-black text-gray-900">{t("partnerPitchTitle")}</h3>
              <p className="text-sm text-gray-500 font-bold leading-relaxed px-4">
                {t("partnerPitchBody")}
              </p>
              <Link href="/partners" className="h-12 flex items-center px-8 bg-blue-600 hover:bg-blue-700 text-white rounded-xl id-eyebrow text-xs transition-all active:scale-95 shadow-lg shadow-blue-200">
                {t("partnerPitchCta")}
              </Link>
            </div>
          </section>
        </div>

        {/* Support CTA */}
        <section className="bg-gray-900 rounded-4xl p-12 text-center text-white relative overflow-hidden">
          <div className="absolute top-0 right-0 w-64 h-64 bg-orange-600/20 blur-[100px] rounded-full" />
          <h2 className="text-3xl font-black mb-2">{t("ctaTitle")}</h2>
          <p className="text-gray-400 font-medium mb-8">
            {t("ctaSubtitle")}
          </p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-4">
            <Link href="/contact" className="h-14 flex items-center px-10 bg-white text-gray-900 rounded-2xl id-eyebrow text-sm hover:bg-orange-600 hover:text-white transition-all">
              {t("ctaButton")}
            </Link>
            <a href="https://wa.me/905422415597" target="_blank" rel="noopener noreferrer" className="h-14 flex items-center px-10 bg-green-500/10 text-green-500 border border-green-500/30 rounded-2xl id-eyebrow text-sm hover:bg-green-500 hover:text-white transition-all">
              WHATSAPP DESTEK
            </a>
          </div>
        </section>
      </div>
    </div>
  );
}
