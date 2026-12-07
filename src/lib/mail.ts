import { Resend } from "resend";
import logger from "@/lib/logger";
import { getSiteBaseUrl } from "@/lib/site-base-url";
import { withTimeout } from "@/lib/async-timeout";
import { renderEmailHtml } from "@/lib/email-template";
import { isRtlLocale } from "@/i18n/locales";

/**
 * NEDEN (2026-08-25): bu üç fonksiyon kayıt/şifre-sıfırlama/mobil-giriş
 * akışlarında DOĞRUDAN `await`leniyor (bkz. `actions/register.ts`,
 * `actions/password-reset.ts`, `api/mobile/auth/otp/route.ts) — yani
 * misafirin "Kayıt Ol" / "Şifremi Sıfırla" butonuna tıkladığı istek, bu e-posta
 * gönderimi bitene kadar sonuçlanmaz. Resend'e yapılan `fetch` çağrısında hiç
 * zaman aşımı yoktu: Resend yavaşlarsa ya da yanıt vermezse istek SÜRESİZ
 * askıda kalır — hesap DB'de zaten oluşturulmuş olsa bile kullanıcı "Kayıt
 * Ol" ekranında sonsuza kadar dönen bir yükleniyor ikonuyla kalırdı.
 */
const MAIL_SEND_TIMEOUT_MS = 8000;

function getResendClient(): Resend | null {
  const key = process.env.RESEND_API_KEY?.trim();
  if (!key) return null;
  return new Resend(key);
}

/*
  KOK ADRES ORTAK YARDIMCIDAN (2026-08-31). Burasi YALNIZCA
  `NEXT_PUBLIC_APP_URL`e bakiyordu; projenin geri kalani once
  `NEXT_PUBLIC_BASE_URL`i okuyor. Yani yalnizca ikincisi tanimliysa -- ki
  `docker-compose.env.example` tam olarak bunu oneriyor -- canonical ve sitemap
  dogru cikarken SIFRE SIFIRLAMA ve DOGRULAMA e-postalari `localhost` isaret
  ediyordu. Kullanici parolasini sifirlayamaz hale gelir ve sebebini goremez.

  Ayrica modul yuklenirken bir kez okunuyordu; artik cagri aninda okunuyor.
*/
const domain = () => getSiteBaseUrl();

export const sendVerificationEmail = async (email: string, token: string, locale: string = "tr") => {
  const resend = getResendClient();
  if (!resend) {
    logger.warn({}, "mail_verification_skipped_no_resend_key");
    return;
  }

  const confirmLink = `${domain()}/${locale}/auth/verify-email?token=${token}`;

  /**
   * NEDEN 6 DİL (2026-08-25'te ölçüldü): bu nesne yalnızca `tr`/`en` içeriyordu;
   * diğer 4 dilde kayıt olan kullanıcı (uygulamanın geri kalanı tam çevrilmişken)
   * doğrulama e-postasını Türkçe alıyordu — kayıt akışının en kritik adımı.
   */
  const content = {
    tr: {
      subject: "E-postanızı Doğrulayın",
      title: "BagajPark'a Hoş Geldiniz!",
      text: "Hesabınızı doğrulamak için lütfen aşağıdaki butona tıklayın:",
      button: "E-postayı Doğrula",
      footer: "Eğer bu işlemi siz yapmadıysanız bu e-postayı görmezden gelebilirsiniz."
    },
    en: {
      subject: "Verify Your Email",
      title: "Welcome to BagajPark!",
      text: "Please click the button below to verify your account:",
      button: "Verify Email",
      footer: "If you did not perform this action, you can safely ignore this email."
    },
    de: {
      subject: "Bestätigen Sie Ihre E-Mail",
      title: "Willkommen bei BagajPark!",
      text: "Bitte klicken Sie auf die Schaltfläche unten, um Ihr Konto zu bestätigen:",
      button: "E-Mail bestätigen",
      footer: "Wenn Sie diese Aktion nicht durchgeführt haben, können Sie diese E-Mail ignorieren."
    },
    fr: {
      subject: "Vérifiez votre e-mail",
      title: "Bienvenue chez BagajPark !",
      text: "Veuillez cliquer sur le bouton ci-dessous pour vérifier votre compte :",
      button: "Vérifier l'e-mail",
      footer: "Si vous n'êtes pas à l'origine de cette action, vous pouvez ignorer cet e-mail en toute sécurité."
    },
    ja: {
      subject: "メールアドレスを確認してください",
      title: "BagajParkへようこそ！",
      text: "アカウントを確認するには、下のボタンをクリックしてください：",
      button: "メールを確認",
      footer: "このアクションに心当たりがない場合は、このメールを無視していただいて構いません。"
    },
    fa: {
      subject: "ایمیل خود را تأیید کنید",
      title: "به BagajPark خوش آمدید!",
      text: "برای تأیید حساب خود، لطفاً روی دکمه زیر کلیک کنید:",
      button: "تأیید ایمیل",
      footer: "اگر این کار را شما انجام نداده‌اید، می‌توانید این ایمیل را نادیده بگیرید."
    },
    ru: {
      subject: "Подтвердите адрес электронной почты",
      title: "Добро пожаловать в BagajPark!",
      text: "Чтобы подтвердить аккаунт, нажмите кнопку ниже:",
      button: "Подтвердить адрес",
      footer: "Если вы не выполняли это действие, просто проигнорируйте это письмо."
    },
    ar: {
      subject: "تأكيد بريدك الإلكتروني",
      title: "مرحبًا بك في BagajPark!",
      text: "لتأكيد حسابك، اضغط على الزر أدناه:",
      button: "تأكيد البريد الإلكتروني",
      footer: "إذا لم تقم بهذا الإجراء، يمكنك تجاهل هذه الرسالة بأمان."
    }
  }[locale] || {
    tr: {
      subject: "E-postanızı Doğrulayın",
      title: "BagajPark'a Hoş Geldiniz!",
      text: "Hesabınızı doğrulamak için lütfen aşağıdaki butona tıklayın:",
      button: "E-postayı Doğrula",
      footer: "Eğer bu işlemi siz yapmadıysanız bu e-postayı görmezden gelebilirsiniz."
    }
  }.tr;

  try {
    const { data, error } = await withTimeout(
      resend.emails.send({
        from: process.env.RESEND_FROM || "BagajPark <info@bagajpark.com>",
        to: email,
        subject: content.subject,
        text: `${content.title}\n\n${content.text}\n\n${confirmLink}\n\n${content.footer}`,
        html: `
        <div dir="${isRtlLocale(locale) ? "rtl" : "ltr"}" style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; background: #ffffff; color: #111827;">
          <h1 style="color: #ea580c;">${content.title}</h1>
          <p style="color: #374151;">${content.text}</p>
          <a href="${confirmLink}"
             style="display: inline-block; background-color: #ea580c; color: white; padding: 12px 24px; text-decoration: none; border-radius: 8px; font-weight: bold; margin: 20px 0;">
            ${content.button}
          </a>
          <p style="margin-top: 24px; font-size: 14px; color: #6b7280;">
            ${content.footer}
          </p>
        </div>
      `,
      }),
      MAIL_SEND_TIMEOUT_MS,
      "verification_email_send",
    );

    if (error) {
      logger.error({ error, email }, "verification_email_error");
    } else {
      logger.info({ email, id: data?.id }, "verification_email_sent");
    }
  } catch (error) {
    logger.error({ error, email }, "verification_email_exception");
  }
};

export const sendPasswordResetEmail = async (
  email: string,
  token: string,
  locale: string = "tr",
  /** Mobil uygulamada girilen 6 haneli kod; yoksa e-posta yalnizca bagi tasir. */
  code?: string,
) => {
  const resend = getResendClient();
  if (!resend) {
    logger.warn({}, "mail_password_reset_skipped_no_resend_key");
    return;
  }

  const resetLink = `${domain()}/${locale}/auth/new-password?token=${token}`;

  /**
   * NEDEN 6 DİL: bu nesne yalnızca `tr`/`en` içeriyordu; şifre sıfırlama —
   * hesabınıza tekrar erişmenin tek yolu — diğer 4 dilde Türkçe geliyordu.
   */
  const byLocale = {
    tr: {
      subject: "Şifrenizi Sıfırlayın",
      title: "Şifre Sıfırlama İsteği",
      text: "Şifrenizi sıfırlamak için lütfen aşağıdaki butona tıklayın:",
      button: "Şifreyi Sıfırla",
      codeText: "Mobil uygulamadan sıfırlıyorsanız bu kodu girin (30 dakika geçerli):",
      codeLabel: "Sıfırlama kodu",
      footer: "Eğer bu işlemi siz yapmadıysanız bu e-postayı görmezden gelebilirsiniz."
    },
    en: {
      subject: "Reset Your Password",
      title: "Password Reset Request",
      text: "Please click the button below to reset your password:",
      button: "Reset Password",
      codeText: "Resetting from the mobile app? Enter this code (valid for 30 minutes):",
      codeLabel: "Reset code",
      footer: "If you did not perform this action, you can safely ignore this email."
    },
    de: {
      subject: "Setzen Sie Ihr Passwort zurück",
      title: "Anfrage zum Zurücksetzen des Passworts",
      text: "Bitte klicken Sie auf die Schaltfläche unten, um Ihr Passwort zurückzusetzen:",
      button: "Passwort zurücksetzen",
      codeText: "Sie setzen es in der App zurück? Geben Sie diesen Code ein (30 Minuten gültig):",
      codeLabel: "Code zum Zurücksetzen",
      footer: "Wenn Sie diese Aktion nicht durchgeführt haben, können Sie diese E-Mail ignorieren."
    },
    fr: {
      subject: "Réinitialisez votre mot de passe",
      title: "Demande de réinitialisation du mot de passe",
      text: "Veuillez cliquer sur le bouton ci-dessous pour réinitialiser votre mot de passe :",
      button: "Réinitialiser le mot de passe",
      codeText: "Vous réinitialisez depuis l'application ? Saisissez ce code (valable 30 minutes) :",
      codeLabel: "Code de réinitialisation",
      footer: "Si vous n'êtes pas à l'origine de cette action, vous pouvez ignorer cet e-mail en toute sécurité."
    },
    ja: {
      subject: "パスワードをリセットしてください",
      title: "パスワードリセットのリクエスト",
      text: "パスワードをリセットするには、下のボタンをクリックしてください：",
      button: "パスワードをリセット",
      codeText: "モバイルアプリからリセットする場合は、このコードを入力してください（30分間有効）：",
      codeLabel: "リセットコード",
      footer: "このアクションに心当たりがない場合は、このメールを無視していただいて構いません。"
    },
    fa: {
      subject: "رمز عبور خود را بازنشانی کنید",
      title: "درخواست بازنشانی رمز عبور",
      text: "برای بازنشانی رمز عبور خود، لطفاً روی دکمه زیر کلیک کنید:",
      button: "بازنشانی رمز عبور",
      codeText: "اگر از اپلیکیشن موبایل بازنشانی می‌کنید، این کد را وارد کنید (۳۰ دقیقه اعتبار دارد):",
      codeLabel: "کد بازنشانی",
      footer: "اگر این کار را شما انجام نداده‌اید، می‌توانید این ایمیل را نادیده بگیرید."
    },
    ru: {
      subject: "Сброс пароля",
      title: "Запрос на сброс пароля",
      text: "Чтобы сбросить пароль, нажмите кнопку ниже:",
      button: "Сбросить пароль",
      codeText: "Сбрасываете пароль в мобильном приложении? Введите этот код (действует 30 минут):",
      codeLabel: "Код сброса",
      footer: "Если вы не выполняли это действие, просто проигнорируйте это письмо."
    },
    ar: {
      subject: "إعادة تعيين كلمة المرور",
      title: "طلب إعادة تعيين كلمة المرور",
      text: "لإعادة تعيين كلمة المرور، اضغط على الزر أدناه:",
      button: "إعادة تعيين كلمة المرور",
      codeText: "هل تعيد التعيين من تطبيق الهاتف؟ أدخل هذا الرمز (صالح لمدة 30 دقيقة):",
      codeLabel: "رمز إعادة التعيين",
      footer: "إذا لم تقم بهذا الإجراء، يمكنك تجاهل هذه الرسالة بأمان."
    }
  };
  const content = byLocale[locale as keyof typeof byLocale] ?? byLocale.tr;

  const codeText = code ? `\n\n${content.codeText}\n${code}` : "";
  // Kod tablo satirinda: kopyalanabilir duz metin, ayri bir elle yazilmis kutu degil.
  const html = renderEmailHtml({
    locale,
    heading: content.title,
    paragraphs: code ? [content.text, content.codeText] : [content.text],
    rows: code ? [{ label: content.codeLabel, value: code, emphasized: true }] : undefined,
    cta: { href: resetLink, label: content.button, variant: "button" },
    footer: content.footer,
  });

  try {
    const { data, error } = await withTimeout(
      resend.emails.send({
        from: process.env.RESEND_FROM || "BagajPark <info@bagajpark.com>",
        to: email,
        subject: content.subject,
        text: `${content.title}\n\n${content.text}\n\n${resetLink}${codeText}\n\n${content.footer}`,
        html,
      }),
      MAIL_SEND_TIMEOUT_MS,
      "password_reset_email_send",
    );

    if (error) {
      logger.error({ error, email }, "password_reset_email_error");
    } else {
      logger.info({ email, id: data?.id }, "password_reset_email_sent");
    }
  } catch (error) {
    logger.error({ error, email }, "password_reset_email_exception");
  }
};

export const sendMobileOtp = async (email: string, code: string, locale: string = "tr") => {
  const resend = getResendClient();
  if (!resend) {
    logger.warn({ email }, "mobile_otp_mail_skipped_no_resend_key");
    return;
  }

  /**
   * NEDEN 6 DİL: bu nesne yalnızca `tr`/`en` içeriyordu; mobil uygulama giriş
   * kodu diğer 4 dilde Türkçe geliyordu.
   */
  const content = {
    tr: {
      subject: "Giriş Kodunuz",
      title: "Giriş Yapmak İçin Kodunuz",
      text: "BagajPark mobil uygulamasına giriş yapmak için kullanacağınız onay kodu:",
      footer: "Bu kod 5 dakika içinde geçerliliğini yitirecektir."
    },
    en: {
      subject: "Your Login Code",
      title: "Your Login Code",
      text: "Here is your verification code to log in to the BagajPark mobile app:",
      footer: "This code will expire in 5 minutes."
    },
    de: {
      subject: "Ihr Anmeldecode",
      title: "Ihr Anmeldecode",
      text: "Hier ist Ihr Bestätigungscode, um sich in der BagajPark-App anzumelden:",
      footer: "Dieser Code läuft in 5 Minuten ab."
    },
    fr: {
      subject: "Votre code de connexion",
      title: "Votre code de connexion",
      text: "Voici votre code de vérification pour vous connecter à l'application mobile BagajPark :",
      footer: "Ce code expirera dans 5 minutes."
    },
    ja: {
      subject: "ログインコード",
      title: "ログインコード",
      text: "BagajParkモバイルアプリにログインするための確認コードです：",
      footer: "このコードは5分後に無効になります。"
    },
    fa: {
      subject: "کد ورود شما",
      title: "کد ورود شما",
      text: "این کد تأیید برای ورود به اپلیکیشن موبایل BagajPark است:",
      footer: "این کد تا ۵ دقیقه دیگر منقضی می‌شود."
    },
    ru: {
      subject: "Ваш код для входа",
      title: "Ваш код для входа",
      text: "Код подтверждения для входа в мобильное приложение BagajPark:",
      footer: "Код действует 5 минут."
    },
    ar: {
      subject: "رمز تسجيل الدخول",
      title: "رمز تسجيل الدخول",
      text: "إليك رمز التحقق لتسجيل الدخول إلى تطبيق BagajPark للهاتف:",
      footer: "تنتهي صلاحية هذا الرمز خلال 5 دقائق."
    }
  }[locale] || {
    tr: {
      subject: "Giriş Kodunuz",
      title: "Giriş Yapmak İçin Kodunuz",
      text: "BagajPark mobil uygulamasına giriş yapmak için kullanacağınız onay kodu:",
      footer: "Bu kod 5 dakika içinde geçerliliğini yitirecektir."
    }
  }.tr;

  try {
    const { data, error } = await withTimeout(
      resend.emails.send({
        from: process.env.RESEND_FROM || "BagajPark <info@bagajpark.com>",
        to: email,
        subject: content.subject,
        text: `${content.title}\n\n${content.text}\n\n${code}\n\n${content.footer}`,
        html: `
        <div dir="${isRtlLocale(locale) ? "rtl" : "ltr"}" style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #eee; border-radius: 12px; background: #ffffff; color: #111827;">
          <h1 style="color: #ea580c;">${content.title}</h1>
          <p style="color: #374151; font-size: 16px;">${content.text}</p>
          <div style="background-color: #f8fafc; padding: 20px; text-align: center; border-radius: 8px; margin: 24px 0;">
            <span style="font-size: 32px; font-weight: bold; letter-spacing: 8px; color: #0f172a;">${code}</span>
          </div>
          <p style="font-size: 14px; color: #6b7280; text-align: center;">
            ${content.footer}
          </p>
        </div>
      `,
      }),
      MAIL_SEND_TIMEOUT_MS,
      "mobile_otp_email_send",
    );

    if (error) {
      logger.error({ error, email }, "mobile_otp_mail_error");
    } else {
      logger.info({ email, id: data?.id }, "mobile_otp_mail_sent");
    }
  } catch (error) {
    logger.error({ error, email }, "mobile_otp_mail_exception");
  }
};


/**
 * Panelden yazılan destek cevabını gerçek e-posta olarak gönderir.
 *
 * `inReplyTo` gelen postanın RFC Message-ID'sidir; `In-Reply-To`/`References`
 * başlıkları sayesinde cevap, misafirin posta kutusunda AYNI yazışmanın altına
 * düşer — yeni bir konu olarak değil. Başarıda Resend'in e-posta id'si döner.
 */
export const sendSupportReplyEmail = async (params: {
  to: string;
  from: string;
  subject: string;
  text: string;
  inReplyTo?: string | null;
}): Promise<{ id: string } | null> => {
  const resend = getResendClient();
  if (!resend) {
    logger.warn({}, "mail_support_reply_skipped_no_resend_key");
    return null;
  }
  const headers: Record<string, string> = {};
  if (params.inReplyTo) {
    headers["In-Reply-To"] = params.inReplyTo;
    headers["References"] = params.inReplyTo;
  }
  /*
    ZAMAN ASIMI (2026-08-31). Bu dosyanin basindaki gerekce diger UC fonksiyon
    icin yazilmisti ama dorduncusu atlanmisti: bu cagri da bir server
    action'da (`actions/contact.ts`) DOGRUDAN `await`leniyor. Resend yanit
    vermezse adminin "Cevap gonder" dugmesi sonsuza kadar doner ve cevabin
    gidip gitmedigi hic ogrenilemez.
  */
  try {
    const { data, error } = await withTimeout(
      resend.emails.send({
        from: params.from,
        to: params.to,
        subject: params.subject,
        text: params.text,
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
      }),
      MAIL_SEND_TIMEOUT_MS,
      "support_reply_send",
    );
    if (error || !data?.id) {
      logger.error({ error }, "mail_support_reply_failed");
      return null;
    }
    return { id: data.id };
  } catch (error) {
    /*
      Zaman asimi da `null` donmeli, FIRLATMAMALI. Cagiran taraf
      (`actions/contact.ts`) `null`i zaten dogru isliyor: kullaniciya
      cevirili bir hata gosteriyor ve gitmemis cevabi kayda YAZMIYOR.
      Firlatirsak o dikkatli davranis atlanir, admin ham bir hata gorur.
    */
    logger.error({ error }, "mail_support_reply_exception");
    return null;
  }
};

/*
  Sifresiz hesapta (kod / Google ile acilmis) sifre belirlenince hesap sahibine
  haber. NEDEN: calinmis bir erisim token'i ile sifre koyulabiliyor ve bu,
  sahibinin hic fark etmedigi kalici bir kimlik bilgisi olurdu.
*/
const PASSWORD_SET_COPY: Record<string, { subject: string; heading: string; text: string; footer: string }> = {
  tr: {
    subject: "Hesabınıza şifre belirlendi",
    heading: "Şifre belirlendi",
    text: "BagajPark hesabınız için bir şifre belirlendi. Artık e-posta ve şifrenizle de giriş yapabilirsiniz.",
    footer: "Bu işlemi siz yapmadıysanız uygulamada \"Şifremi unuttum\" ile şifrenizi hemen yenileyin ve bize yazın.",
  },
  en: {
    subject: "A password was set on your account",
    heading: "Password set",
    text: "A password was set for your BagajPark account. You can now also sign in with your e-mail and password.",
    footer: "If this was not you, reset your password with \"Forgot password\" in the app right away and contact us.",
  },
  de: {
    subject: "Für Ihr Konto wurde ein Passwort festgelegt",
    heading: "Passwort festgelegt",
    text: "Für Ihr BagajPark-Konto wurde ein Passwort festgelegt. Sie können sich jetzt auch mit E-Mail und Passwort anmelden.",
    footer: "Wenn Sie das nicht waren, setzen Sie Ihr Passwort in der App über \"Passwort vergessen\" sofort zurück und schreiben Sie uns.",
  },
  fr: {
    subject: "Un mot de passe a été défini sur votre compte",
    heading: "Mot de passe défini",
    text: "Un mot de passe a été défini pour votre compte BagajPark. Vous pouvez désormais aussi vous connecter avec votre e-mail et votre mot de passe.",
    footer: "Si ce n'était pas vous, réinitialisez immédiatement votre mot de passe via \"Mot de passe oublié\" dans l'application et contactez-nous.",
  },
  ja: {
    subject: "アカウントにパスワードが設定されました",
    heading: "パスワードが設定されました",
    text: "BagajParkアカウントにパスワードが設定されました。今後はメールアドレスとパスワードでもログインできます。",
    footer: "心当たりがない場合は、アプリの「パスワードを忘れた場合」からすぐにパスワードを再設定し、ご連絡ください。",
  },
  fa: {
    subject: "برای حساب شما رمز عبور تعیین شد",
    heading: "رمز عبور تعیین شد",
    text: "برای حساب BagajPark شما رمز عبور تعیین شد. اکنون می‌توانید با ایمیل و رمز عبور نیز وارد شوید.",
    footer: "اگر این کار را شما انجام نداده‌اید، فوراً از «فراموشی رمز عبور» در برنامه رمز خود را بازنشانی کنید و با ما تماس بگیرید.",
  },
  ru: {
    subject: "Для вашего аккаунта установлен пароль",
    heading: "Пароль установлен",
    text: "Для вашего аккаунта BagajPark установлен пароль. Теперь вы можете входить также по адресу электронной почты и паролю.",
    footer: "Если это были не вы, сразу сбросьте пароль через «Забыли пароль?» в приложении и свяжитесь с нами.",
  },
  ar: {
    subject: "تم تعيين كلمة مرور لحسابك",
    heading: "تم تعيين كلمة المرور",
    text: "تم تعيين كلمة مرور لحسابك في BagajPark. يمكنك الآن أيضًا تسجيل الدخول باستخدام بريدك الإلكتروني وكلمة المرور.",
    footer: "إذا لم تكن أنت من قام بذلك، فأعد تعيين كلمة المرور فورًا عبر «نسيت كلمة المرور» في التطبيق وتواصل معنا.",
  },
};

export const sendPasswordSetNotice = async (email: string, locale: string = "tr") => {
  const resend = getResendClient();
  if (!resend) {
    logger.warn({}, "mail_password_set_skipped_no_resend_key");
    return;
  }
  const lang = locale in PASSWORD_SET_COPY ? locale : "tr";
  const c = PASSWORD_SET_COPY[lang];
  try {
    const { error } = await withTimeout(
      resend.emails.send({
        from: process.env.RESEND_FROM || "BagajPark <info@bagajpark.com>",
        to: email,
        subject: c.subject,
        text: `${c.heading}\n\n${c.text}\n\n${c.footer}`,
        html: renderEmailHtml({ locale: lang, heading: c.heading, paragraphs: [c.text], footer: c.footer }),
      }),
      MAIL_SEND_TIMEOUT_MS,
      "password_set_notice_send",
    );
    if (error) logger.error({ error }, "password_set_notice_error");
  } catch (error) {
    logger.error({ error }, "password_set_notice_exception");
  }
};

/**
 * Kanitsiz konmus sifre ilk giris kanitinda silindiginde (`markEmailVerifiedByLogin`)
 * adresin sahibine haber. Sessiz silme, sifreyi kendi koymus gercek kullaniciyi
 * web'de "gecersiz bilgi" hatasiyla bas basa birakiyordu (2026-11-29 QA).
 */
const PASSWORD_REMOVED_COPY: Record<string, { subject: string; heading: string; text: string; footer: string }> = {
  tr: {
    subject: "Hesabınızdaki şifre kaldırıldı",
    heading: "Şifreniz kaldırıldı",
    text: "BagajPark hesabınızdaki şifre, e-posta adresiniz doğrulanmadan önce belirlenmişti. Adresinizi bu girişle doğruladığınız için güvenlik gereği o şifreyi kaldırdık ve diğer oturumları kapattık.",
    footer: "Şifreyle giriş yapmak isterseniz \"Şifremi unuttum\" ile ya da profilinizden yeni bir şifre belirleyebilirsiniz. Kodla, Google ya da Apple ile girişiniz etkilenmez.",
  },
  en: {
    subject: "The password on your account was removed",
    heading: "Your password was removed",
    text: "The password on your BagajPark account had been set before your e-mail address was verified. Because you have now verified the address by signing in, we removed that password and signed out other sessions as a precaution.",
    footer: "To sign in with a password, set a new one with \"Forgot password\" or from your profile. Signing in with a code, Google or Apple is not affected.",
  },
  de: {
    subject: "Das Passwort Ihres Kontos wurde entfernt",
    heading: "Ihr Passwort wurde entfernt",
    text: "Das Passwort Ihres BagajPark-Kontos wurde festgelegt, bevor Ihre E-Mail-Adresse bestätigt war. Da Sie die Adresse nun durch Ihre Anmeldung bestätigt haben, haben wir dieses Passwort vorsorglich entfernt und andere Sitzungen abgemeldet.",
    footer: "Wenn Sie sich mit einem Passwort anmelden möchten, legen Sie über „Passwort vergessen“ oder in Ihrem Profil ein neues fest. Die Anmeldung per Code, Google oder Apple ist nicht betroffen.",
  },
  fr: {
    subject: "Le mot de passe de votre compte a été supprimé",
    heading: "Votre mot de passe a été supprimé",
    text: "Le mot de passe de votre compte BagajPark avait été défini avant la vérification de votre adresse e-mail. Comme vous venez de vérifier cette adresse en vous connectant, nous avons supprimé ce mot de passe et fermé les autres sessions par précaution.",
    footer: "Pour vous connecter avec un mot de passe, définissez-en un nouveau via « Mot de passe oublié » ou depuis votre profil. La connexion par code, Google ou Apple n'est pas affectée.",
  },
  ja: {
    subject: "アカウントのパスワードが削除されました",
    heading: "パスワードが削除されました",
    text: "BagajParkアカウントのパスワードは、メールアドレスの確認前に設定されたものでした。今回のログインでアドレスが確認されたため、安全のためそのパスワードを削除し、他のセッションをログアウトしました。",
    footer: "パスワードでログインする場合は、「パスワードを忘れた場合」またはプロフィールから新しいパスワードを設定してください。コード、Google、Appleでのログインには影響ありません。",
  },
  fa: {
    subject: "رمز عبور حساب شما حذف شد",
    heading: "رمز عبور شما حذف شد",
    text: "رمز عبور حساب BagajPark شما پیش از تأیید نشانی ایمیل تعیین شده بود. چون اکنون با ورود خود نشانی را تأیید کردید، برای امنیت آن رمز را حذف کردیم و نشست‌های دیگر را بستیم.",
    footer: "برای ورود با رمز عبور، از «فراموشی رمز عبور» یا از نمایه خود رمز تازه‌ای تعیین کنید. ورود با کد، Google یا Apple تغییری نکرده است.",
  },
  ru: {
    subject: "Пароль вашего аккаунта удалён",
    heading: "Ваш пароль удалён",
    text: "Пароль вашего аккаунта BagajPark был установлен до подтверждения адреса электронной почты. Поскольку вы подтвердили адрес этим входом, мы в целях безопасности удалили этот пароль и завершили другие сеансы.",
    footer: "Чтобы входить по паролю, задайте новый через «Забыли пароль?» или в профиле. Вход по коду, через Google или Apple не затронут.",
  },
  ar: {
    subject: "تمت إزالة كلمة المرور من حسابك",
    heading: "تمت إزالة كلمة المرور",
    text: "كانت كلمة المرور لحسابك في BagajPark قد عُيّنت قبل تأكيد عنوان بريدك الإلكتروني. وبما أنك أكدت العنوان الآن بتسجيل الدخول، فقد أزلنا كلمة المرور تلك وسجّلنا الخروج من الجلسات الأخرى على سبيل الاحتياط.",
    footer: "لتسجيل الدخول بكلمة مرور، عيّن كلمة جديدة عبر «نسيت كلمة المرور» أو من ملفك الشخصي. لا يتأثر تسجيل الدخول برمز أو عبر Google أو Apple.",
  },
};

/** Hata FIRLATMAZ: giris akisi icinden beklenir, e-posta sorunu girisi dusurmemeli. */
export const sendPasswordRemovedNotice = async (email: string, locale: string = "tr") => {
  const resend = getResendClient();
  if (!resend) {
    logger.warn({}, "mail_password_removed_skipped_no_resend_key");
    return;
  }
  const lang = locale in PASSWORD_REMOVED_COPY ? locale : "tr";
  const c = PASSWORD_REMOVED_COPY[lang];
  try {
    const { error } = await withTimeout(
      resend.emails.send({
        from: process.env.RESEND_FROM || "BagajPark <info@bagajpark.com>",
        to: email,
        subject: c.subject,
        text: `${c.heading}\n\n${c.text}\n\n${c.footer}`,
        html: renderEmailHtml({ locale: lang, heading: c.heading, paragraphs: [c.text], footer: c.footer }),
      }),
      MAIL_SEND_TIMEOUT_MS,
      "password_removed_notice_send",
    );
    if (error) logger.error({ error }, "password_removed_notice_error");
  } catch (error) {
    logger.error({ error }, "password_removed_notice_exception");
  }
};

/** KVKK dışa aktarımı: JSON ek olarak, hesabın doğrulanmış adresine. */
const DATA_EXPORT_COPY: Record<string, { subject: string; heading: string; text: string; note: string; footer: string }> = {
  tr: {
    subject: "BagajPark: Kişisel veri dışa aktarımın",
    heading: "Verilerin ekte",
    text: "İsteğin üzerine hesabınla ilişkili kişisel verileri ekteki JSON dosyasında gönderiyoruz: profil, rezervasyonlar, değerlendirmeler, onaylanan metinler ve varsa dükkan ile aracı bilgileri.",
    note: "Güvenlik için IBAN ve vergi/kimlik numaraları yalnızca son 4 hanesiyle yer alır. Dosyayı başkalarıyla paylaşma.",
    footer: "Bu isteği sen yapmadıysan şifreni değiştir ve bize yaz.",
  },
  en: {
    subject: "BagajPark: Your personal data export",
    heading: "Your data is attached",
    text: "As requested, the attached JSON file contains the personal data linked to your account: profile, bookings, reviews, accepted documents and, where relevant, shop and affiliate details.",
    note: "For security, IBAN and tax/ID numbers show only their last 4 digits. Do not share this file with others.",
    footer: "If you did not request this, change your password and contact us.",
  },
  de: {
    subject: "BagajPark: Export Ihrer personenbezogenen Daten",
    heading: "Ihre Daten im Anhang",
    text: "Wie angefordert enthält die angehängte JSON-Datei die mit Ihrem Konto verknüpften personenbezogenen Daten: Profil, Buchungen, Bewertungen, akzeptierte Dokumente und gegebenenfalls Geschäfts- und Partnerdaten.",
    note: "Aus Sicherheitsgründen werden IBAN sowie Steuer- und Ausweisnummern nur mit den letzten 4 Stellen angezeigt. Geben Sie diese Datei nicht weiter.",
    footer: "Wenn Sie das nicht angefordert haben, ändern Sie Ihr Passwort und schreiben Sie uns.",
  },
  fr: {
    subject: "BagajPark : export de vos données personnelles",
    heading: "Vos données en pièce jointe",
    text: "Comme demandé, le fichier JSON joint contient les données personnelles liées à votre compte : profil, réservations, avis, documents acceptés et, le cas échéant, informations de commerce et d'affiliation.",
    note: "Par sécurité, l'IBAN et les numéros fiscaux ou d'identité n'affichent que leurs 4 derniers chiffres. Ne partagez pas ce fichier.",
    footer: "Si vous n'êtes pas à l'origine de cette demande, changez votre mot de passe et contactez-nous.",
  },
  ja: {
    subject: "BagajPark: 個人データのエクスポート",
    heading: "データを添付しました",
    text: "ご依頼に基づき、アカウントに関連する個人データ(プロフィール、予約、レビュー、同意した文書、該当する場合は店舗およびアフィリエイト情報)を添付のJSONファイルでお送りします。",
    note: "安全のため、IBANおよび税番号・身分証番号は末尾4桁のみ表示されます。このファイルを他人と共有しないでください。",
    footer: "このリクエストに心当たりがない場合は、パスワードを変更し、ご連絡ください。",
  },
  fa: {
    subject: "BagajPark: خروجی داده‌های شخصی شما",
    heading: "داده‌های شما پیوست است",
    text: "بنا به درخواست شما، فایل JSON پیوست داده‌های شخصی مرتبط با حسابتان را دارد: نمایه، رزروها، نظرها، متن‌های پذیرفته‌شده و در صورت وجود اطلاعات فروشگاه و همکاری در فروش.",
    note: "برای امنیت، IBAN و شماره‌های مالیاتی/شناسایی فقط با ۴ رقم آخر نمایش داده می‌شوند. این فایل را با دیگران به اشتراک نگذارید.",
    footer: "اگر این درخواست را شما نداده‌اید، رمز عبور خود را تغییر دهید و با ما تماس بگیرید.",
  },
  ru: {
    subject: "BagajPark: выгрузка ваших персональных данных",
    heading: "Ваши данные во вложении",
    text: "По вашему запросу во вложенном JSON-файле собраны персональные данные, связанные с вашим аккаунтом: профиль, бронирования, отзывы, принятые документы, а также при наличии данные магазина и партнёрской программы.",
    note: "В целях безопасности IBAN и налоговые/идентификационные номера показаны только последними 4 цифрами. Не передавайте этот файл другим людям.",
    footer: "Если вы не отправляли этот запрос, смените пароль и свяжитесь с нами.",
  },
  ar: {
    subject: "BagajPark: نسخة من بياناتك الشخصية",
    heading: "بياناتك مرفقة",
    text: "بناءً على طلبك، يحتوي ملف JSON المرفق على البيانات الشخصية المرتبطة بحسابك: الملف الشخصي والحجوزات والتقييمات والمستندات المقبولة، وكذلك عند الاقتضاء بيانات المتجر وبرنامج التسويق بالعمولة.",
    note: "لأسباب أمنية، لا يظهر من رقم IBAN والرقم الضريبي ورقم الهوية سوى آخر 4 أرقام. لا تشارك هذا الملف مع الآخرين.",
    footer: "إذا لم تطلب ذلك، فغيّر كلمة المرور وتواصل معنا.",
  },
};

/** Basarida `true`; anahtar yoksa ya da gonderim duserse `false` (cagiran hakki yakmaz). */
export const sendDataExportEmail = async (params: {
  email: string;
  locale: string;
  filename: string;
  json: string;
}): Promise<boolean> => {
  const resend = getResendClient();
  if (!resend) {
    logger.warn({}, "mail_data_export_skipped_no_resend_key");
    return false;
  }
  // Mobilin `ru` gibi web'de olmayan dilleri Turkce yerine Ingilizce alir.
  const lang = params.locale in DATA_EXPORT_COPY ? params.locale : params.locale ? "en" : "tr";
  const c = DATA_EXPORT_COPY[lang];
  try {
    const { error } = await withTimeout(
      resend.emails.send({
        from: process.env.RESEND_FROM || "BagajPark <info@bagajpark.com>",
        to: params.email,
        subject: c.subject,
        text: `${c.heading}\n\n${c.text}\n\n${c.note}\n\n${c.footer}`,
        html: renderEmailHtml({ locale: lang, heading: c.heading, paragraphs: [c.text, c.note], footer: c.footer }),
        attachments: [{ filename: params.filename, content: Buffer.from(params.json, "utf8"), contentType: "application/json" }],
      }),
      MAIL_SEND_TIMEOUT_MS,
      "data_export_email_send",
    );
    if (error) {
      logger.error({ error }, "data_export_email_error");
      return false;
    }
    return true;
  } catch (error) {
    logger.error({ error }, "data_export_email_exception");
    return false;
  }
};
