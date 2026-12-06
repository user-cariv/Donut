using System;

namespace DonutBlocker.Services;

/// <summary>A small list that ships inside the app so protection works before any list is downloaded.</summary>
public static class BuiltIn
{
    public static readonly string[] Domains = (
        "doubleclick.net googlesyndication.com googleadservices.com adservice.google.com 2mdn.net " +
        "pagead2.googlesyndication.com googletagservices.com adnxs.com adsrvr.org advertising.com " +
        "taboola.com outbrain.com criteo.com criteo.net pubmatic.com rubiconproject.com openx.net " +
        "casalemedia.com indexww.com amazon-adsystem.com media.net smartadserver.com adform.net " +
        "bidswitch.net sharethrough.com yieldmo.com triplelift.com 33across.com teads.tv revcontent.com " +
        "mgid.com popads.net popcash.net propellerads.com exoclick.com juicyads.com adcash.com " +
        "adsterra.com onclickads.net adskeeper.com zedo.com serving-sys.com adsafeprotected.com " +
        "moatads.com innovid.com spotxchange.com springserve.com lijit.com contextweb.com yieldlab.net " +
        "gumgum.com adcolony.com applovin.com unityads.unity3d.com vungle.com chartboost.com " +
        "inmobi.com mopub.com ads.mopub.com startapp.com supersonicads.com ironsrc.com fyber.com " +
        "tapjoy.com admob.com ad.doubleclick.net googleads.g.doubleclick.net " +
        "google-analytics.com analytics.google.com scorecardresearch.com quantserve.com hotjar.com " +
        "hotjar.io mouseflow.com fullstory.com crazyegg.com mixpanel.com analytics.twitter.com " +
        "ads-twitter.com analytics.tiktok.com ads.tiktok.com px.ads.linkedin.com snap.licdn.com " +
        "bat.bing.com clarity.ms mc.yandex.ru chartbeat.com chartbeat.net bluekai.com demdex.net " +
        "omtrdc.net everesttech.net krxd.net pippio.com rlcdn.com tapad.com id5-sync.com " +
        "app-measurement.com appsflyer.com kochava.com singular.net " +
        "flurry.com crashlytics.com ads.yahoo.com adtech.com advertising.yahoo.com " +
        "ads.facebook.com pixel.facebook.com an.facebook.com ads.linkedin.com ads.pinterest.com " +
        "ads.reddit.com events.reddit.com ads.youtube.com " +
        "smartclip.net adition.com adition.de adscale.de adtelligent.com improvedigital.com " +
        "advertising.com adblade.com adbrite.com adbutler.com adgear.com adgrx.com admixer.net " +
        "adsymptotic.com adtechus.com bannerflow.com bidtheatre.com btrll.com conversantmedia.com " +
        "districtm.io emxdgt.com eyeota.net getclicky.com gwallet.com liadm.com mathtag.com " +
        "mookie1.com nexac.com nr-data.net outbrainimg.com pswec.com sitescout.com " +
        "sovrn.com tribalfusion.com turn.com undertone.com yldbt.com zemanta.com"
    ).Split(' ', StringSplitOptions.RemoveEmptyEntries);
}
