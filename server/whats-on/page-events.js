"use strict";

const { parse, parseFragment } = require("parse5");
const { addDays, dateContext, daysBetween, findClocks, findDates, findMonth, fold, heldOn, isOnlyDay, isOnlyMonth, onHeldDays, readDateText, readOccasion, readStamp, weekdayOf, withoutSaleDays } = require("./event-dates");
const { siteElsewhere, statedInAddress } = require("./large-towns");
const { categoryOf, isUsable } = require("./categories");

// Reads the events of any calendar page without a model. Each layer gives the same
// kind of event; they are merged so that the richest description of an event wins.
const LAYERS = ["json_ld", "ical", "events_calendar", "embedded_json", "cards"];
const MAX_EVENTS = 1200;
const MAX_DATES = 120;
const EXPAND_DAYS = 120;
// A "running event" longer than this is a permanent offer, not an event.
const MAX_RUN_DAYS = 1100;
// Broken pages may nest thousands of boxes; real content is never this deep.
const MAX_DEPTH = 400;

// ---- Text and links -----------------------------------------------------

// A soft hyphen says where a word may break; it is not a gap in it.
const tidy = value => String(value ?? "").replace(/\u00ad/g, "").replace(/[\s\u00a0\u200b]+/g, " ").replace(/ ([,.;:!?])(?=\s|$)/g, "$1").trim();

function fragmentText(node) {
  if (node.nodeName === "#text") return node.value;
  if (["script", "style"].includes(node.tagName)) return "";
  const inner = (node.childNodes || []).map(fragmentText).join("");
  return ["br", "p", "div", "li", "h1", "h2", "h3", "h4"].includes(node.tagName) ? ` ${inner} ` : inner;
}

// Titles in data are often escaped once or twice ("Mat &amp;amp; vin").
function plain(value) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  let text = String(value).slice(0, 5000);
  for (let i = 0; i < 2 && /[<&]/.test(text); i += 1) text = fragmentText(parseFragment(text));
  return tidy(text);
}

function absolute(value, base) {
  if (typeof value !== "string" || !value.trim() || value.length > 2000) return null;
  try {
    const url = new URL(value.trim(), base);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    [...url.searchParams.keys()].filter(key => /^(?:utm_\w+|fbclid|gclid)$/.test(key)).forEach(key => url.searchParams.delete(key));
    return url.href;
  } catch { return null; }
}

const hostOf = url => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };
const pathOf = url => { try { const at = new URL(url); return decodeURI(at.pathname).toLowerCase(); } catch { return ""; } };
const withoutHash = url => String(url || "").replace(/#.*$/, "").replace(/\/$/, "");
const sameSite = (left, right) => {
  const a = hostOf(left), b = hostOf(right);
  return Boolean(a) && (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`));
};

const NOT_TITLES = new RegExp(`^(?:${[
  "(?:read|show|see|view|learn|find out|load|discover) (?:more|all|less|details?|event|dates?).*", "more(?: info(?:rmation)?| details| about.*)?", "(?:buy|get|book)(?: your)?(?: tickets?| now| here| online)?", "tickets?(?: (?:&|and) info(?:rmation)?| kaufen)?", "book(?:ing)?", "details?", "explore related.*", "related .*(?:images?|events?|articles?|exhibitions?)", "info(?:rmation)?", "sold out", "free(?: entry| admission)?", "share", "save", "add to calendar.*", "(?:event )?website", "now (?:playing|showing|on)", "coming soon", "show ?times?(?: (?:and|&) tickets)?", "(?:full )?(?:live music )?listings", "calendar overview", "kalender(?:over(?:blik|sigt)|oversikt|ubersicht)", "arrangementer", "begivenheder", "forestillinger", "forestallningar", "utstallningar", "udstillinger", "konserter", "koncerter", "konzerte", "ausstellungen", "vorstellungen", "exhibitions?", "concerts", "performances", "screenings", "exposiciones", "conciertos", "expositions", "spectacles", "mostre", "spettacoli", "concerti", "register", "rsvp", "cancelled", "next", "prev(?:ious)?", "back", "close", "menu", "today", "all events?", "events?", "calendar", "map", "home", "contact",
  "(?:salong(?:en)?|saal|sala|salle|sal|screen|scen|zaal|auditorium|screening room)(?: ?[\\da-e]{1,2})?", "(?:bio|kino|biograf|cinema) ?\\d{1,2}", "las mer.*", "lank till .*", "driftinformation", "visa (?:mer|alla).*", "(?:kop )?biljett(?:er)?", "boka(?: nu| biljett(?:er)?)?", "mer info(?:rmation)?", "till (?:evenemanget|biljetter).*", "evenemang", "kalender", "slutsalt", "fullsatt", "(?:fatal|fa) (?:platser|biljetter) kvar", "(?:few|last|limited) tickets.*", "installt", "fri entre",
  "mehr(?: erfahren| lesen| infos?| dazu)?", "weiterlesen", "zur? (?:veranstaltung|ticket|web).*", "karten(?: kaufen)?", "ausverkauft", "veranstaltungen", "programm", "anmelden", "abgesagt",
  "(?:lire|voir|en savoir) (?:la suite|plus|tout).*", "en savoir \\+", "reserver", "billetterie", "acheter.*", "complet", "gratuit", "agenda",
  "(?:leer|ver|saber) (?:mas|todo).*", "comprar(?: entradas| bilhetes?)?", "entradas?", "agotado", "gratis", "eventos", "(?:ler|ver|saber) mais.*", "bilhetes?", "esgotado", "entrada livre",
  "(?:leggi|scopri)(?: di)? (?:tutto|piu).*", "scopri", "acquista.*", "biglietti", "eventi", "lees (?:meer|verder).*", "meer (?:info|informatie|lezen)", "bestel.*", "uitverkocht", "kaarten",
  "laes mere.*", "les mer.*", "kob billet(?:ter)?", "kjop billett(?:er)?", "billett?(?:er)?", "udsolgt", "utsolgt", "lue lisaa.*", "osta liput", "liput", "loppuunmyyty",
  "vec(?: o dogodku| informacij)?", "preberi vec", "nakup.*", "kupi.*", "vstopnice", "ulaznice", "razprodano", "prijava", "wiecej", "czytaj wiecej", "kup bilet.*", "bilety", "vice(?: informaci)?", "vstupenky", "koupit.*", "predchozi", "dalsi", "detail(?:ji|y)?",
  "περισσοτερα", "εισιτηρια", "devam[iı].*", "bilet(?: al)?", "detayl[iı].*", "詳細.*", "もっと.*", "続きを.*", "チケット.*", "一覧.*", "開催中", "終了", "イベント", "公演情報", "お知らせ",
].join("|")})[\\s.!…>→»-]*$`, "iu");
// "Biljetter till lör 23 januari kl 19:00" is the button of one evening.
const TICKETS_FOR = /^(?:(?:buy|get|book|kop|boka|kob|kjop|kaufen|acheter|reserver|comprar) )?(?:biljett(?:er)?|billett?(?:er)?|tickets?|karten|billets?|entradas?|bilhetes?|biglietti|kaarten|bilety|liput) (?:till|til|to|for|fur|zum|zur|pour|para|per|voor|na) (?:\p{L}+\.? )?\d/u;
// A ticket link beside the title can contain both the start and a seat count.
// It belongs to the performance card, not to the group of title links.
const SEAT_STATUS = /^(?:(?:[01]?\d|2[0-3]):[0-5]\d\s*h?\.?\s+)?[¡!]?(?:disponible|(?:ya )?solo quedan? \d+ (?:plazas?|entradas?))[!.]?$/;
const isButtonText = text => NOT_TITLES.test(fold(text)) || TICKETS_FOR.test(fold(text)) || SEAT_STATUS.test(fold(text));
// Opening hours, notices and calls for a cast stand among the events of many houses.
const NOTICE = /(?<!\p{L})(?:opening (?:hours|times)|oppettider(?:na)?|offnungszeiten|horaires d'ouverture|horario de apertura|horarios?|orari(?:o)? di apertura|openingstijden|abningstider|apningstider|aukioloajat|delovni cas|radno vrijeme)(?!\p{L})\s*:?$|(?<!\p{L})(?:will be closed|is closed|remains? closed|closed (?:to the public|for (?:the )?(?:season|holidays?|public))|holder (?:jule)?(?:ferie)?lukket|har stangt|haller stangt|bleibt geschlossen|sera ferme|estara cerrad[oa]|sara chius[oa]|estara fechad[oa])(?!\p{L})|^(?:open|closed|stangt|geschlossen|ferme|cerrado|chiuso) (?:today|idag|heute|aujourd'hui|hoy|oggi)$|^(?:idag|i dag|today|heute|aujourd'hui|hoy|oggi) (?:stangt|closed|geschlossen|ferme|cerrado|chiuso)$|営業時間|開館時間|休館日?の|のお知らせ|お願い$|スタッフ募集|キャスト(?:を)?募集|募集します$/u;
// "kl 19:30 -" and ", opens in a new tab" are what is left when a name is missing.
const withoutLinkNotes = text => text.replace(/[\s,(–—-]*(?:\(?(?:link )?opens in (?:a )?new (?:tab|window)\)?|oppnas i (?:ett )?nytt fonster|öppnas i (?:ett )?nytt fönster|öffnet in (?:einem )?neue[mn] (?:fenster|tab)|s'ouvre dans un nouvel onglet)[.)]*/giu, "").trim();
const isBareClock = text => /\d[:.h]\d\d/i.test(text) && (fold(text).replace(/(?<!\p{L})(?:kl|um|at|uhr|as|a las|alle|h|om|om kl)(?!\p{L})/gu, "").match(/\p{L}/gu) || []).length < 2;

// "Fra 280 Kr.", "Dansk tale, eng. tekst", "Support: Wolter" and "0 events, 28" are
// about an event, or about a day in a month's table; none is the name of one.
const CURRENCY = "(?:kr|sek|nok|dkk|eur|euros?|gbp|usd|chf|czk|kc|pln|zl|huf|zar|r(?=\\d{2})|yen|jpy|円|€|£|\\$|¥|,-|:-)";
const PRICE_ONLY = new RegExp(`^(?=.*\\d)(?=.*${CURRENCY})(?:(?:fra|fran|from|ab|desde|des de|a partir de|a partire da|da|vanaf|od|alk|pris|price|preis|prix|precio|preco|entre|entree|eintritt|vvk|ak|adv|door|tickets?|billet(?:ter|s)?|biljett(?:er)?|inkl|incl|gebyr|fee|excl|exkl|gebuhr(?:en)?|zzgl|og|and|und|och|et|y|e|${CURRENCY})(?![a-z])[.:]?\\s*|r(?=\\d)|[\\d.,:\\s/+–—-]+)+$`, "u");
const TONGUE = "(?:dansk?|da|eng(?:elsk|lish|lisch|elska)?|en|svenska?|sv|swedish|norsk?|deutsche?|german|de|fransk?|french|francais|fr|spansk?|spanish|espanol|es|italiano?|original|orig|org|japanese|castellano|catala|portugues)";
const SPEECH = "(?:tale|tekst(?:et)?|tal|text(?:ad|ning)?|undertext(?:er)?|sprache?|fassung|untertiteln?|subs?|subtitles?|subtitled|spoken|audio|version|ov|omu|omeu|omdu|vost(?:fr|f)?|legendado|legendada|dobrado|dobrada|dubbed|dublado|dublada)";
const VERSION_ONLY = new RegExp(`^(?=.*(?<![a-z])${SPEECH}(?![a-z]))(?=.*(?<![a-z])(?:${TONGUE}|omu|omeu|omdu|vost(?:fr|f)?)(?![a-z]))(?:(?:${TONGUE}|${SPEECH}|mit|m|med|with|utan|uden|uten|no|ingen|[2-4]d|imax|atmos)(?![a-z])|[.,/|()&+·\\s-])+$`, "u");
const ABOUT_ONE = /^open post by .*$|^(?:our |all )?(?:up ?coming|next) (?:events|shows|gigs|concerts|parties|exhibitions)$|^(?:get|buy|book) (?:your )?tickets?(?: now| here| online)?(?=\W|$).*(?:→|\bfrom \W?\d).*$|^.*\bnot a concert ticket\b.*$|^.*\badd[- ]on ticket\b.*$|^alternate side parking$|^(?:closed|private(?: (?:event|hire|party))?|visitar|showtimes and tickets|up ?coming lives(?!\p{L}).*)$|^(?:showtimes|now (?:playing|showing)|coming soon|(?:ny)?premiar(?: \d.*)?)(?:\s*\P{L}*)$|^(?:aa|na|al-anon)(?: ?[-–:]| (?:meeting|central|group|big book)).*$|^(?:corsi|corso|cursos?|kurse?|courses?|cours|kurser?) .*(?:settimanal|semanal|wochentlich|weekly|hebdomadaire|trimestr|annual).*$|^(?:winter|summer|sommer|sommar|jul|weihnachts|christmas)[ -]?(?:pause|paus|break|uppehall|ferien|sperre)$|^(?:betriebsferien|(?:reservation|reservierung|reserva|prenotazione|bokning|booking) (?:obligatoire|recommandee|conseillee|erforderlich|obligatoria|kravs|required|recommended)|spielfrei|ingen forestallning|no performance|relache|chiuso|private event|closed for a private event)$|^(?:©|\(c\) |(?:foto|photo|bild|image|billede|bilde)(?:graf|grafi|credit)?s?\s*[:©]).*$|^abo(?:nnement)?s? \d+$|^(?:support|supp|special guests?|gast|gaste|opvarmning|uppvarmning|forband|doors?|dorre|inslapp|einlass)\s*:.*$|^(?:venteliste|vantelista|warteliste|waiting list)$|^(?:italiano|inglese|francese|english|francais|deutsch|espanol|versione originale|lingua originale)$|^(?:stagione|saison|season|temporada|spielzeit|sasong|saeson|sesong)(?: \p{L}+)? 20\d\d(?:[/–-]\d{2,4})?$|^\d+ (?:events?|evenemang|begivenheder|arrangementer|veranstaltung(?:en)?|eventos?|evenements?|eventi)(?:,? ?\d{1,2})?$/u;
// "Eventos para 29 diciembre" is a day in a month's table, "piątek, sobota i święta" a price list's, and "***** 2% are added" a footnote.
const ABOUT_A_DAY = /^(?:eventos? (?:para|del)|events? (?:for|on)|evenements? (?:du|le)|veranstaltungen (?:am|fur)|eventi (?:del|per)) (?:el |the )?(?:\p{L}+ )?\d.*$|^\*{3,}.*$|^(?:ab|von) \d{1,2}(?:[:.]\d\d)?(?: uhr)? geoffnet.*$|^courtesy of .*$|^(?:table|private|group) bookings?$|^opens in a new (?:tab|window)\.?$|^(?:full )?live music listings$|^(?:les |our |all )?(?:expositions|exhibitions|ausstellungen|exposiciones)$|^(?:past|passate?|archivio|archive|archiv|tidigare) \|.*$|^(?:prossimamente|eventi e prevendite|rezerwuj(?: .*)?|historia klubu|match ?cent(?:er|re)|(?:infor )?ditt besok|plan your visit|wir suchen .*|we(?:'re| are) hiring.*|vi soker (?:dig|personal|medarbetare).*)$|^.*\d ?m(?:²|2)(?![\p{L}\p{N}]).*(?:gaste|guests|personen|people|invitati|gaster).*$|^(?:ruszaja zapisy|registration (?:is )?(?:now )?open|anmalan oppen).*$/u;
const WEEKDAY = "(?:mon|tues|wednes|thurs|fri|satur|sun)days?|mandag(?:ar)?|tisdag(?:ar)?|onsdag(?:ar)?|torsdag(?:ar)?|fredag(?:ar)?|lordag(?:ar)?|sondag(?:ar)?|(?:mon|diens|donners|frei|sams|sonn)tags?|mittwochs?|lundis?|mardis?|mercredis?|jeudis?|vendredis?|samedis?|dimanches?|lunes|martes|miercoles|jueves|viernes|sabados?|domingos?|lunedi|martedi|mercoledi|giovedi|venerdi|sabato|domenica|poniedzialek|wtorek|sroda|czwartek|piatek|sobota|niedziela";
const ONLY_WEEKDAYS = new RegExp(`^(?=.*(?:${WEEKDAY}))(?:(?:${WEEKDAY}|and|och|und|et|y|e|i|till|to|bis|swieta|holidays|helgdagar|feiertage|jours feries|festivos|festivi)(?![\\p{L}])|[\\s,/&–-])+$`, "u");
// Rooms to rent, vacancies, the shop's shelves and how to get there.
const ABOUT_THE_HOUSE = /\/(?:shops?\/(?:info|news|blog|topics)|jobs?|karriere|careers?|lavora-con-noi|kontakt|contact(?:-us)?|contatti|contacto|categoria-prodotto|product-category|produkt-kategorie|categoria-producto|flaechen|raeume|vermietung|room-hire|venue-hire|private-hire|rooms|event-spaces?|meeting-rooms?|function-rooms?|conference-rooms?|table-booking|priser|oppettider)(?:\/|$|[?#])/i;
const isAboutTheHouse = url => ABOUT_THE_HOUSE.test(String(url || "").replace(/^https?:\/\/[^/]+/, ""));
/** false for what stands among the events and is about them, or about the house. */
// "1月 1日(金)" is a square of the month, coupons, points and postage are the shop's.
const ABOUT_THE_SHOP = /^\d{1,2}月\s*\d{1,2}日(?:\s*\(.\))?$|^イベント\s*(?:\(.*\))?$|クーポン|送料|配送|ポイント(?:アップ|カード)|オンラインストア|お届け・返信/u;
const isEventName = text => { const plain = fold(text).trim(); return !ABOUT_THE_SHOP.test(String(text).normalize("NFKC").trim()) && !ABOUT_A_DAY.test(plain) && !ONLY_WEEKDAYS.test(plain) && !ABOUT_ONE.test(plain); };
const isAboutOne = text => { const plain = fold(text); return !isEventName(text) || PRICE_ONLY.test(plain) || VERSION_ONLY.test(plain); };

function isTitle(text) {
  if (text.length < 3 || text.length > 160 || isAboutOne(text)) return false;
  if ((text.match(/\p{L}/gu) || []).length < 2 || isButtonText(text) || isBareClock(text) || NOTICE.test(fold(text))) return false;
  // "berlin.museum →" is a link to a site and a long full sentence is a description.
  return !/^(?:https?:|www\.)|^[\w-]+(?:\.[\w-]+)*\.[a-z]{2,12}\s*[→»>]?$|[{}]|cookie|javascript/i.test(text) && !(text.length > 90 && /[.…]$/.test(text));
}

// "Exposition du 15 octobre 2026 au 21 février 2027" says what and when, and has no name.
const KIND_AND_DAYS = /^(?:(?:exposition|exhibition|ausstellung|utstallning|udstilling|utstilling|mostra|exposicion|exposicao|tentoonstelling|concert|konzert|konsert|koncert|concerto|concierto|spectacle|show|vom|von|bis|du|au|le|les|dal|al|del|from|to|until|fran|fra|till|til|och|og|und|et|and|e|y|de|a|jusqu|van|tot|met)(?: |$))+$/u;
// "Fri 15 Jan – Jazz night" is called "Jazz night"; a bare date is no title at all.
function titleWithoutDate(text, context) {
  if (text.length < 40 && isOnlyMonth(text, context)) return "";
  if (!/\d/.test(text)) return text;
  const dates = findDates(text, context).filter(date => !date.weak);
  if (!dates.length) return text;
  const rest = dates.reduceRight((value, date) => value.slice(0, date.at) + value.slice(date.stop), text);
  const clocks = findClocks(rest, context);
  const bare = clocks.reduceRight((value, clock) => value.slice(0, clock.at) + value.slice(clock.end), rest);
  if ((bare.match(/\p{L}/gu) || []).length < 4 || KIND_AND_DAYS.test(fold(bare).replace(/[^\p{L}]+/gu, " ").trim())) return "";
  if (dates[0].at === 0) return text.slice(dates[0].stop).replace(/^[\s\-–—|:·•,.]+/, "") || text;
  // "King Lear – 26 Dec" says its day after a dash.
  const last = dates.at(-1), before = text.slice(0, last.at);
  return last.stop >= text.trimEnd().length && /\s[-–—|•]\s*$/.test(before) ? before.replace(/[\s\-–—|•]+$/, "") || text : text;
}

const EVENT_WORDS = "events?|event-?calendar|calendars?|calendario|calendrier|kalender|kalendar|kalendarz|kalendarium|koledar|agenda|evenemang(?:skalender)?|evenements?|evenimente|eventos?|eventi|"
  + "programm?e?|programma|programacao|programacion|programmation|programmazione|spielplan|veranstaltung(?:en|skalender)?|termine|whats-?on|what-s-on|upcoming|shows?|concerts?|konserter|konzerte|conciertos|performances?|"
  + "cartelera|cartellone|spettacoli|appuntamenti|evenementen|voorstellingen|arrangement(?:er)?|begivenheder|hva-skjer|det-sker|det-skjer|tapahtum(?:at|akalenteri)|ohjelma(?:isto)?|prireditve|dogodki|spored|program|"
  + "dogadanja|dogadaji|raspored|wydarzenia|repertuar|akce|udalosti|esdeveniments|activitats|activites|actividades|atividades|sorties|sortir|etkinlik(?:ler)?|takvim|exhibitions?|utstallningar|ausstellungen|expositions?|exposiciones|"
  + "event-list|schedule|lineup|εκδηλωσεις|προγραμμα|イベント.*|公演.*|催し.*|スケジュール|カレンダー|展覧会";
const EVENT_PATH = new RegExp(`(?:^|[^\\p{L}])(?:${EVENT_WORDS})(?:[^\\p{L}]|$)`, "iu");
const NEWS_PATH = /(?:^|[/_-])(?:news|nyhet(?:er)?|nyheter|aktuelles|aktuellt|aktuelt|nieuws|noticias?|noticies|actualites?|actus?|notizie|novice|novosti|vijesti|uutiset|blogg?|press(?:e|emeddelanden)?|artiklar|articles?|magazine?|topics|haberler|aktualnosci|aktuality)(?:[/_-]|$)/i;

// ---- The page as a light tree -------------------------------------------

const SKIPPED = new Set(["script", "style", "noscript", "template", "svg", "select", "iframe", "head", "nav", "footer", "dialog", "textarea"]);
const INLINE = new Set(["b", "i", "em", "strong", "sup", "sub", "mark", "u", "small", "font", "wbr"]);
const CONSENT = /(?:^|[-_\s])(?:cookie|consent|gdpr|onetrust|cookiebot)/i;
const HEADINGS = /^h[1-6]$/;

const attributesOf = node => Object.fromEntries((node.attrs || []).map(({ name, value }) => [name, value]));
// "eventLocation", "event__location" and "event-location" read alike.
// Template names such as "field--type-image" say nothing about the content.
const wordsOf = value => String(value || "").replace(/(?:^|\s)(?:field|media|node|paragraph|block)--(?:type|view-mode|label)-\S+/g, " ").replace(/([a-z])([A-Z])/g, "$1-$2").replace(/[_\s]+/g, " ").toLowerCase();

function readTree(html) {
  const page = { language: null, title: "", links: [], elements: [], runs: [], breaks: new Set(), scripts: [], heads: [], forms: [], data: [] };
  let gap = true;
  const visit = (node, parent, hidden, depth = 0) => {
    if (depth > MAX_DEPTH) return;
    if (node.nodeName === "#text") {
      if (hidden || !node.value) return;
      if (!node.value.trim()) { gap ||= /\s/.test(node.value); return; }
      page.runs.push({ text: node.value, owner: parent, gap });
      gap = false;
      return;
    }
    if (!node.tagName) { (node.childNodes || []).forEach(child => visit(child, parent, hidden, depth + 1)); return; }
    const tag = node.tagName, attrs = attributesOf(node);
    if (tag === "html") page.language = attrs.lang || attrs["xml:lang"] || null;
    if (tag === "title" && !page.title) page.title = tidy(fragmentText(node));
    if (tag === "link" || tag === "meta") page.heads.push({ tag, ...attrs });
    if (tag === "script") { page.scripts.push({ type: attrs.type || "", id: attrs.id || "", text: node.childNodes?.[0]?.value || "" }); return; }
    if (tag === "br") page.breaks.add(page.runs.length);
    if (tag === "form") page.forms.push({ node, attrs });
    for (const [name, value] of Object.entries(attrs)) if (value.length > 80 && /^\s*(?:\{|\[)/.test(value)) page.data.push({ name, text: value });
    // Site builders name a field for their own filters and tests: fs-list-field="title".
    const words = wordsOf(`${attrs.class || ""} ${attrs.itemprop || ""} ${attrs["fs-list-field"] || attrs["fs-cmsfilter-field"] || attrs["fs-cmssort-field"] || attrs["data-testid"] || ""}`);
    // <html class="cookies-not-set"> tells the state of the page, not that all of it is a banner.
    // A panel that opens over the page: what a subscription holds, a booking form.
    const popup = attrs.tabindex === "-1" && /(?:^|\s)(?:offcanvas|modal)(?:\s|$)/.test(attrs.class || "");
    const skipped = hidden || popup || SKIPPED.has(tag) || !["html", "body", "main"].includes(tag) && CONSENT.test(`${attrs.class || ""} ${attrs.id || ""}`);
    const element = { tag, attrs, parent, words, index: page.elements.length, last: 0, from: page.runs.length, to: 0, kids: [], skipped };
    page.elements.push(element);
    if (parent) parent.kids.push(element);
    if (tag === "a" && attrs.href) page.links.push(element);
    if (!INLINE.has(tag)) gap = true;
    for (const child of (tag === "template" ? node.content : node).childNodes || []) visit(child, element, skipped, depth + 1);
    if (!INLINE.has(tag)) gap = true;
    element.to = page.runs.length;
    element.last = page.elements.length - 1;
  };
  visit(parse(html), null, false);
  return page;
}

const textOf = (page, from, to) => tidy(page.runs.slice(from, to).map(run => (run.gap ? " " : "") + run.text).join(""));
const elementText = (page, element) => textOf(page, element.from, element.to);

function linkText(node, page) {
  return elementText(page, node) || tidy(node.attrs["aria-label"] || node.attrs.title || "");
}

// ---- One event ----------------------------------------------------------

const CANCELLED = /(?<!\p{L})(?:cancell?ed|installt|installd|abgesagt|entfallt|annulee?s?|cancelad[oa]s?|suspendid[oa]|cancel[·.]?lat|annullat[oa]|afgelast|geannuleerd|aflyst|avlyst|peruttu|odpovedan[oa]?|otkazan[oa]?|odwolan[eya]|zruseno|ματαιωνεται|ακυρωθηκε|iptal(?: edildi)?|anulat[aă]?|elmarad|tuhistatud|atcelts|atcelta|atsaukt[ai]s?|отмен(?:ен[аоы]?|[её]н[аоы]?)|скасовано|otkazuje se|^(?:zrusen[yea]|отказан[оа]?)$)(?!\p{L})|公演中止|開催中止|【中止】/u;
const isCancelled = text => CANCELLED.test(fold(text));

const POSTPONED = /(?<!\p{L})(?:postponed|uppskjut(?:en|et|na)|report(?:ee?s?|es)|a[pj]lazad[oa]s?|pos(?:puest|post)[oa]s?|ajornat|ajornada|adiad[oa]s?|rinviat[oaie]|uitgesteld|udsat|udskudt|utsatt|lykatty|prestavljen[oa]?|odgoden[oa]?|odlozen[oay]?|αναβαλλεται|αναβληθηκε|ertelendi|(verschoben|framflytta(?:d|t|de)|verplaatst|siirretty|przelozon[eya]))(?!\p{L})|延期(?!公演)/u;
const MOVED_FROM = /^\s*(?:from|fran|vom|von|du|de|del|dal|van|fra|z|ze|s|iz)\s/;

// "Postponed" alone calls the printed day off; "postponed to 12 March" gives the new one.
// "Verschoben" alone means moved, and a list then often prints the new day already.
function postponement(text, context) {
  const word = fold(text).match(POSTPONED);
  if (!word) return null;
  const rest = text.slice(word.index + word[0].length), isFrom = MOVED_FROM.test(fold(rest)), read = readDateText(rest, context);
  if (!read || read.weak) return isFrom || word[1] ? null : { cancelled: true };
  if (isFrom && !read.ends_on) return { old: rest };
  return { when: isFrom || read.open_start ? { ...read, starts_on: read.ends_on, ends_on: null } : read };
}

const cleanFact = (value, max) => { const text = plain(value).replace(/https?:\/\/[^\s,]+/g, "").replace(/^[\s,;:|–—-]+|[\s,;|–—-]+$/g, "").replace(/^[\p{L}\s]{1,12}:$/u, ""); return text && text.length <= max && /[\p{L}\d]/u.test(text) && !/^[\da-f]{8}-[\da-f-]{27}$/i.test(text) ? text : null; };
// "13,00 € 18,00 € Ulaznice": the name of the ticket button is not part of the price.
const withoutButton = price => { const last = price?.match(/^(.*\d.*?)\s+(\p{L}+)$/u); return last && isButtonText(last[2]) ? last[1] : price; };
const coordinate = (value, limit) => { const number = typeof value === "string" && !value.trim() ? NaN : Number(value); return value !== null && Number.isFinite(number) && number !== 0 && Math.abs(number) <= limit ? number : null; };

const streetless = text => !/\p{L}(?:straße|strasse|gasse|gatan|vägen|gade|vej|straat|laan|katu)$|(?<!\p{L})(?:street|st\.?|road|rd\.?|avenue|ave\.?|lane|rue|calle|via|rua|carrer|soi|thanon|ถนน|ซอย)(?!\p{L})/iu.test(text);

// "Cabo Beach, 12 S Arm Rd, Cape Town" printed as one is a venue and its address.
function splitVenue(venue, address) {
  // "Lotus Arena, Phuket, Thailand" begins with the house, "12 High St, York, England" does not.
  const house = venue ? null : statedInAddress(address)?.house;
  if (house?.length > 2 && !/\d/.test(house) && streetless(house)) return { venue: house, address };
  const whole = venue?.replace(/\s*\+?\s*(?:Google Maps?|Karte anzeigen|Visa karta|View map)$/i, "") || null, parts = whole ? whole.split(/\s*,\s*/) : [];
  const named = parts[0]?.length > 2 && !/^\d+[a-z]?\s\p{L}/iu.test(parts[0]);
  if (parts.length < 3 && whole === venue && (named || !address)) return { venue, address };
  return { venue: named ? parts[0] : null, address: address || (parts.length > 1 || !named ? whole : null) };
}

// "søndag 27. december" in the box where another card has its venue.
function isDayText(text, context) {
  if (!text || !context || !/\d/.test(text)) return false;
  const dates = findDates(text, context).filter(date => !date.weak), rest = dates.reduceRight((value, date) => value.slice(0, date.at) + value.slice(date.stop), text);
  return dates.length > 0 && (rest.match(/\p{L}/gu) || []).length <= 10;
}

function makeEvent(fields, page) {
  // "Details for Swan Lake" is the text of a link for screen readers.
  let title = withoutLinkNotes(plain(fields.title)).replace(/^(?:n[aá]zov|n[aá]zev|naslov|title|titel|titre|t[ií]tulo|titolo):\s+/i, "").replace(/^(?:detail(?:infos?|informationen|s)?|mehr(?: infos?| informationen)?|more(?: info(?:rmation)?)?|read more|l[aä]s mer|en savoir plus)\s+(?:zu[mr]?|[uü]ber|for|about|on|om|sur)\s+/i, "");
  // 'Tickets for the concert "Our 90s" in Pattaya' sells an evening by that name.
  title = title.replace(/^tickets (?:for|to) (?:the )?(?:(?:concert|show|festival|party)(?: of the group)? )?(?=["“„«])/i, "");
  // "Perth Cup at Corner Bar" with a small "20+" set against it.
  const age = /^(.*\p{L})((?:18|20|21)\+)$/u.exec(title);
  if (age) title = age[1];
  if (title.length > 160) title = `${title.slice(0, 157).replace(/\s+\S*$/, "")}...`;
  if (!isTitle(title) || !fields.starts_on || page.reading && title.length < 40 && isOnlyMonth(title, page.reading)) return null;
  const lat = coordinate(fields.lat, 90), lng = coordinate(fields.lng, 180), pair = lat !== null && lng !== null;
  const url = absolute(fields.url, page.url);
  return {
    title,
    starts_on: fields.starts_on,
    ends_on: fields.ends_on > fields.starts_on ? fields.ends_on : null,
    dates: fields.dates?.length > 1 ? fields.dates : null,
    ...(fields.dates?.length > 1 && !fields.time && fields.clocks ? { clocks: fields.clocks } : {}),
    time: fields.time || null,
    end_time: fields.time && fields.end_time !== fields.time ? fields.end_time || null : null,
    ...splitVenue(isDayText(cleanFact(fields.venue, 240), page.reading) ? null : cleanFact(fields.venue, 240), cleanFact(fields.address, 240)),
    city: cleanFact(fields.city, 80),
    lat: pair ? lat : null, lng: pair ? lng : null,
    url: url || page.url,
    categories: [...new Set([...(age ? [age[2]] : []), ...(fields.categories || [])].map(value => cleanFact(value, 60)).filter(Boolean))].slice(0, 12),
    price: withoutButton(cleanFact(fields.price, 60)),
    cancelled: Boolean(fields.cancelled) || isCancelled(title),
    year_inferred: Boolean(fields.year_inferred),
    year_sure: fields.year_sure !== false,
    own_url: Boolean(url) && withoutHash(url) !== withoutHash(page.url),
    written: fields.written || null,
  };
}

// First and last moment of an event as fields. A night past midnight is one day,
// and the first day's clock says nothing about the later days of a long run.
function spanFields(start, end) {
  // "01:00 to 23:59" is how a site's own software writes a whole day.
  const filler = start.time <= "01:00" && end?.date === start.date && ["11:59", "23:59"].includes(end.time);
  const midnight = !start.time || start.time === "00:00" || filler;
  const fields = { starts_on: start.date, ends_on: null, dates: null, time: midnight ? null : start.time, end_time: null, written: start.instant ? start.written : null };
  if (!end || end.date < start.date) return fields;
  const nights = daysBetween(start.date, end.date), endClock = end.time && !["23:59", "00:00"].includes(end.time) ? end.time : null;
  if (nights === 0) return { ...fields, end_time: fields.time && endClock > fields.time ? endClock : null };
  if (nights === 1 && end.time && end.time <= "06:00" && !(fields.time && end.time > "00:00")) return fields;
  if (nights === 1 && fields.time && end.time && end.time <= "12:00" && end.time < fields.time) return { ...fields, end_time: end.time };
  // "Ends 18 January 00:00" is the close of the 17th.
  return { ...fields, ends_on: end.time === "00:00" && !midnight ? addDays(end.date, -1) : end.date, time: null };
}

// Midnight UTC to midnight UTC is a site's way to write whole days, not a night in the place.
function wholeDays(start, end, context) {
  const midnight = moment => moment?.utc && ["00:00", "23:59"].includes(moment.written.time);
  const plainDay = moment => ({ ...moment, date: moment.written.date, time: null, instant: false });
  if (!midnight(start) || start.written.time !== "00:00" || start.time === "00:00" || end && !midnight(end)) return [start, end];
  if (!end && !context.utcMidnightIsDate && !(start.time < "06:00")) return [start, end];
  return [plainDay(start), end && { ...plainDay(end), date: end.written.time === "00:00" && end.written.date > start.written.date ? addDays(end.written.date, -1) : end.written.date }];
}

// A date in data: a stamp, or words as on a printed page.
function readMoment(value, context) {
  const first = Array.isArray(value) ? value[0] : value;
  if (typeof first !== "string" && typeof first !== "number") return null;
  const stamp = readStamp(first, context);
  if (stamp) return stamp;
  if (typeof first !== "string" || first.length > 200) return null;
  const read = readDateText(first, context);
  return read && !read.weak ? { date: read.starts_on, time: read.time, end: read.ends_on, dates: read.dates, inferred: read.year_inferred, written: null, instant: false } : null;
}

// ---- JSON-LD ------------------------------------------------------------

const NOT_EVENTS = /^(?:Publication|Broadcast|OnDemand|Delivery|UserInteraction|Sale)Event$/;
const typesOf = node => [].concat(node["@type"] || []).map(type => String(type).replace(/^.*[/#:]/, ""));
const isEventNode = node => typesOf(node).some(type => /Event$|^(?:Festival|Hackathon|EventSeries)$/.test(type) && !NOT_EVENTS.test(type));

function parseJson(text) {
  const source = String(text || "").trim().replace(/^<!--|-->$|^\/\*\s*<!\[CDATA\[\s*\*\/|\/\*\s*\]\]>\s*\*\/$/g, "").replace(/;\s*$/, "");
  try { return JSON.parse(source); } catch { /* repaired below */ }
  try { return JSON.parse(source.replace(/[\u0000-\u001f]+/g, " ").replace(/,\s*([}\]])/g, "$1")); } catch { return null; }
}

function eventNodes(value, found = [], parent = null, depth = 0) {
  if (depth > 25 || !value || typeof value !== "object") return found;
  if (Array.isArray(value)) { value.forEach(item => eventNodes(item, found, parent, depth + 1)); return found; }
  const own = isEventNode(value);
  if (own) found.push({ node: value, parent });
  for (const key of Object.keys(value)) {
    if (key !== "superEvent") eventNodes(value[key], found, own ? value : parent, depth + 1);
  }
  return found;
}

const WEEKDAY_NAMES = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

// Days of a daily or weekly rule, from its first day to at most 120 days from today.
function expandRule({ start, until, count, every, step, weekdays, except = [] }, today) {
  const stop = [until, addDays(today, EXPAND_DAYS)].filter(Boolean).sort()[0];
  const days = [], left = weekdays?.length ? weekdays : [weekdayOf(start)];
  const monday = addDays(start, -weekdayOf(start));
  let seen = 0;
  for (let day = start, i = 0; day <= stop && i < 4000; i += 1, day = addDays(day, 1)) {
    const fits = every === "day" ? daysBetween(start, day) % step === 0 && (!weekdays?.length || weekdays.includes(weekdayOf(day)))
      : left.includes(weekdayOf(day)) && Math.floor(daysBetween(monday, day) / 7) % step === 0;
    if (!fits) continue;
    seen += 1;
    if (count && seen > count) break;
    if (day >= today && !except.includes(day)) days.push(day);
  }
  return days.slice(0, MAX_DATES);
}

function scheduleFields(schedule, context) {
  const start = readMoment(schedule?.startDate, context);
  const frequency = String(schedule?.repeatFrequency || "").match(/^P?(\d*)(D|W|daily|weekly)/i);
  if (!start || !frequency) return null;
  const weekdays = [].concat(schedule.byDay || []).map(value => WEEKDAY_NAMES.indexOf(String(value).replace(/^.*\//, "").toLowerCase())).filter(day => day >= 0);
  const dates = expandRule({ start: start.date, until: readMoment(schedule.endDate, context)?.date, count: Number(schedule.repeatCount) || null,
    every: /^d/i.test(frequency[2]) ? "day" : "week", step: Number(frequency[1]) || 1, weekdays,
    except: [].concat(schedule.exceptDate || []).map(value => readMoment(value, context)?.date) }, context.today);
  const clock = value => String(value || "").match(/^([01]\d|2[0-3]):[0-5]\d/)?.[0] || null;
  return dates.length ? { starts_on: dates[0], dates, time: clock(schedule.startTime), end_time: clock(schedule.endTime) } : null;
}

function placeOf(location) {
  const places = [].concat(location || []).filter(Boolean);
  const place = places.find(value => typeof value === "string" || !typesOf(value).includes("VirtualLocation"));
  if (!place) return places.length ? { online: true } : {};
  if (typeof place === "string") return /^https?:/.test(place) ? {} : { venue: place };
  const address = [].concat(place.address || [])[0], geo = [].concat(place.geo || [])[0];
  const parts = typeof address === "string" ? address : address && [address.streetAddress, address.postalCode, address.addressLocality]
    .map(plain).filter(Boolean).filter((value, index, all) => all.indexOf(value) === index).join(", ");
  return { venue: place.name || (typesOf(address || {}).length ? null : address?.name), address: parts || null, city: typeof address === "object" ? address?.addressLocality : null,
    lat: geo?.latitude ?? place.latitude, lng: geo?.longitude ?? place.longitude };
}

function priceOf(offers) {
  const offer = [].concat(offers || []).find(value => value && (value.price ?? value.lowPrice ?? null) !== null && value.price !== "");
  if (!offer) return null;
  const low = plain(offer.lowPrice ?? offer.price), high = plain(offer.highPrice);
  if (!/\d/.test(low)) return low;
  return [high && high !== low ? `${low}–${high}` : low, plain(offer.priceCurrency)].filter(Boolean).join(" ");
}

const ownLink = (node, page) => [node.url, node["@id"], node.mainEntityOfPage?.["@id"] ?? node.mainEntityOfPage].flat()
  .find(value => typeof value === "string" && /^(?:https?:|\/)/.test(value) && !/#/.test(value) && absolute(value, page.url));

function readJsonLd(page, context) {
  const found = page.scripts.filter(script => /ld\+json/i.test(script.type)).flatMap(script => eventNodes(parseJson(script.text)));
  const stamps = found.map(({ node }) => readStamp([].concat(node.startDate)[0], {})).filter(stamp => stamp?.utc);
  // Every start at midnight UTC means the site stamps whole days, not clocks.
  const reading = { ...context, utcMidnightIsDate: stamps.length > 0 && stamps.every(stamp => stamp.written.time === "00:00") };
  return found.flatMap(({ node, parent }) => {
    const datedParts = eventNodes(node.subEvent).some(part => part.node.startDate);
    const place = placeOf(node.location || parent?.location);
    if (place.online || datedParts || /OnlineEventAttendanceMode/.test(node.eventAttendanceMode || "")) return [];
    const facts = { ...place, title: node.name || node.headline || parent?.name, url: ownLink(node, page) || ownLink(parent || {}, page), price: priceOf(node.offers),
      categories: [...typesOf(node).filter(type => !["Event", "EventSeries"].includes(type)).map(type => type.replace(/Event$/, "")), ...[].concat(node.genre || [], node.eventType || [])],
      cancelled: /Cancelled|Postponed|MovedOnline/i.test(JSON.stringify(node.eventStatus || "")) };
    const schedules = [].concat(node.eventSchedule || []).map(schedule => scheduleFields(schedule, reading)).filter(Boolean);
    if (schedules.length) return schedules.map(fields => makeEvent({ ...facts, ...fields }, page));
    const first = readMoment(node.startDate, reading);
    if (!first) return [];
    const [start, end] = wholeDays(first, readMoment(node.endDate, reading) || (first.end ? { date: first.end, time: null } : null), reading);
    return [makeEvent({ ...facts, ...spanFields(start, end), dates: start.dates, year_inferred: start.inferred }, page)];
  }).filter(Boolean);
}

// ---- iCal ---------------------------------------------------------------

const ICAL_DAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
const unescapeIcal = value => String(value || "").replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1");

function icalEntries(body) {
  const lines = body.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n"), entries = [];
  let entry = null, nested = 0;
  for (const line of lines) {
    if (/^BEGIN:VEVENT/i.test(line)) { entry = {}; nested = 0; continue; }
    if (/^END:VEVENT/i.test(line)) { if (entry) entries.push(entry); entry = null; continue; }
    if (!entry) continue;
    if (/^BEGIN:/i.test(line)) nested += 1;
    else if (/^END:/i.test(line)) nested -= 1;
    else if (!nested) {
      const match = line.match(/^([\w-]+)((?:;[^:;"]*(?:"[^"]*")?[^:;]*)*):(.*)$/);
      if (match) (entry[match[1].toUpperCase()] ||= []).push(match[3]);
    }
  }
  return entries;
}

function icalMoment(value, context) {
  const match = String(value || "").match(/^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)?(Z)?)?/);
  if (!match) return null;
  const day = `${match[1]}-${match[2]}-${match[3]}`;
  // A clock with TZID is already the place's wall clock.
  return readStamp(match[4] ? `${day}T${match[4]}:${match[5]}:00${match[7] || ""}` : day, context);
}

function icalDates(rule, start, except, context) {
  const parts = Object.fromEntries(String(rule).toUpperCase().split(";").map(part => part.split("=")));
  if (!["DAILY", "WEEKLY"].includes(parts.FREQ)) return null;
  return expandRule({ start: start.date, until: icalMoment(parts.UNTIL, context)?.date, count: Number(parts.COUNT) || null,
    every: parts.FREQ === "DAILY" ? "day" : "week", step: Number(parts.INTERVAL) || 1, except,
    weekdays: (parts.BYDAY || "").split(",").map(day => ICAL_DAYS.indexOf(day)).filter(day => day >= 0) }, context.today);
}

function readIcal(body, page, context) {
  const entries = icalEntries(body);
  // A moved or changed session is listed on its own and replaces the rule's day.
  const moved = new Map();
  for (const entry of entries) if (entry["RECURRENCE-ID"]) moved.set(entry.UID?.[0], [...(moved.get(entry.UID?.[0]) || []), icalMoment(entry["RECURRENCE-ID"][0], context)?.date]);
  return entries.map(entry => {
    const start = icalMoment(entry.DTSTART?.[0], context);
    if (!start) return null;
    let end = icalMoment(entry.DTEND?.[0], context);
    // The end of an all-day entry is the day after.
    if (end && !end.time && !start.time) end = { ...end, date: addDays(end.date, -1) };
    const except = [...(entry.EXDATE || []).flatMap(value => value.split(",")).map(value => icalMoment(value, context)?.date), ...(entry["RECURRENCE-ID"] ? [] : moved.get(entry.UID?.[0]) || [])];
    let dates = entry.RRULE ? icalDates(entry.RRULE[0], start, except, context) : null;
    if (dates && !dates.length) return null;
    if (entry.RDATE) dates = [...new Set([...(dates || [start.date]), ...entry.RDATE.flatMap(value => value.split(",")).map(value => icalMoment(value, context)?.date).filter(Boolean)])].sort();
    const location = unescapeIcal(entry.LOCATION?.[0]), [venue, ...street] = location.split(/\s*,\s*/);
    const [lat, lng] = String(entry.GEO?.[0] || "").split(/[;,]/);
    const span = spanFields(start, end);
    return makeEvent({ ...span, ...(dates ? { starts_on: dates[0], ends_on: null, dates, written: null } : {}), title: unescapeIcal(entry.SUMMARY?.[0]), venue: /^https?:/.test(venue) ? null : venue,
      address: street.length ? location : null, lat: lat || null, lng: lng || null, url: entry.URL?.[0], categories: (entry.CATEGORIES || []).flatMap(value => unescapeIcal(value).split(",")),
      cancelled: /CANCELLED/i.test(entry.STATUS?.[0] || "") }, page);
  }).filter(Boolean);
}

// ---- The Events Calendar and other JSON ---------------------------------

function readEventsCalendar(data, page, context) {
  return data.events.map(event => {
    const start = readMoment(event.start_date, context);
    if (!start) return null;
    const venue = [].concat(event.venue || [])[0] || {};
    const span = spanFields(event.all_day ? { ...start, time: null } : start, readMoment(event.end_date, context));
    return makeEvent({ ...span, title: event.title, url: event.url, venue: venue.venue, city: venue.city, lat: venue.geo_lat, lng: venue.geo_lng, price: event.cost,
      address: [venue.address, venue.zip, venue.city].map(plain).filter(Boolean).join(", "), categories: (event.categories || []).map(category => category?.name) }, page);
  }).filter(Boolean);
}

const TITLE_KEYS = ["title", "name", "event_title", "eventtitle", "event_name", "eventname", "titulo", "titre", "titel", "titolo", "nom", "naam", "nombre", "naziv", "headline", "heading", "subject", "summary"];
const START_KEY = /^(?:event_?)?(?:start|begin|starts|from|first|opening|startar|von|debut|inicio|inizio|desde|fra)(?:_?(?:date|time|datetime|at|on|day|datum|dato|zeit|s_at|s_on|date_?time|date_?local|date_?utc))*$|^(?:date|datum|dato|fecha|data)_?(?:start|from|begin|debut|inicio|inizio|von|od)$/;
const END_KEY = /^(?:event_?)?(?:end|ends|to|until|last|closing|slut|bis|fin|fine|till|til)(?:_?(?:date|time|datetime|at|on|day|datum|dato|date_?time|date_?local|date_?utc))*$|^(?:date|datum|dato|fecha|data)_?(?:end|to|until|fin|fine|bis|do)$/;
const PLAIN_DATE_KEY = /^(?:event_?)?(?:date|dates|datum|dato|fecha|fechas|when|day|datetime|date_?time|occurrences?|sessions?|performances?|showtimes?|schedule|termine|next_?date|next_?occurrence)$/;
const URL_KEYS = ["url", "link", "href", "permalink", "event_url", "eventurl", "path", "uri", "canonical_url", "canonicalurl", "full_url", "slug", "fullslug", "full_slug"];
const VENUE_KEYS = ["venue", "location", "place", "venue_name", "venuename", "location_name", "locationname", "lieu", "ort", "plats", "lugar", "local", "luogo", "venues", "locations", "stage", "spielort"];
const CATEGORY_KEYS = ["category", "categories", "type", "types", "genre", "genres", "tags", "event_type", "eventtype", "subjects", "kategorie"];

const keyed = object => new Map(Object.keys(object).map(key => [key.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase().replace(/-/g, "_"), object[key]]));
// Text held directly, as {rendered}, or as one text per language.
function wordsIn(value, context) {
  if (typeof value === "string" || typeof value === "number") return plain(value);
  if (!value || typeof value !== "object") return "";
  if (Array.isArray(value)) return wordsIn(value[0], context);
  for (const key of ["rendered", ...context.languages, "name", "title", "text", "value", "label"]) if (value[key]) return wordsIn(value[key], context);
  return "";
}

function momentsIn(value, context, depth = 0) {
  if (value === null || value === undefined || depth > 4) return [];
  if (Array.isArray(value)) return value.slice(0, 400).flatMap(item => momentsIn(item, context, depth + 1));
  if (typeof value !== "object") { const start = readMoment(value, context); return start ? [{ start, end: start.end ? { date: start.end, time: null } : null }] : []; }
  const fields = keyed(value), start = [...fields].find(([key, item]) => START_KEY.test(key) && readMoment(item, context));
  if (start) {
    const end = [...fields].find(([key, item]) => END_KEY.test(key) && readMoment(item, context));
    return [{ start: readMoment(start[1], context), end: end ? readMoment(end[1], context) : null }];
  }
  return [...fields].filter(([key]) => PLAIN_DATE_KEY.test(key)).flatMap(([, item]) => momentsIn(item, context, depth + 1));
}

function jsonLink(fields, title, page) {
  for (const key of URL_KEYS) {
    const value = fields.get(key);
    if (typeof value !== "string" || !value) continue;
    if (/^https?:|^\//.test(value)) return value;
    // A bare slug says where the page is only when the page itself links to it.
    const slug = value.replace(/^\/|\/$/g, "").toLowerCase(), link = page.links.find(node => pathOf(absolute(node.attrs.href, page.url)).replace(/\/$/, "").endsWith(`/${slug}`));
    if (slug && link) return link.attrs.href;
  }
  return page.links.find(node => title.length > 5 && node.to - node.from < 40 && elementText(page, node).includes(title))?.attrs.href || null;
}

// {title, url, info: {start, end, location}}: the facts lie one step down, in a part
// that says so and has no name of its own. Periods of sale or of a season are not it.
const FACTS_KEY = /^(?:event_?)?(?:info|details?|data|attributes|fields|acf|when|time|dates?|occasion)$/;
function unfolded(object) {
  const fields = keyed(object);
  if (Array.isArray(object) || [...fields.keys()].some(key => START_KEY.test(key) || PLAIN_DATE_KEY.test(key) && typeof fields.get(key) !== "object")) return null;
  const inner = [...fields].filter(([key, value]) => FACTS_KEY.test(key) && value && typeof value === "object" && !Array.isArray(value)).map(([, value]) => keyed(value))
    .filter(part => !TITLE_KEYS.some(key => part.get(key)) && [...part.keys()].some(key => START_KEY.test(key)) && [...part.keys()].some(key => END_KEY.test(key)));
  return inner.length === 1 ? Object.fromEntries([...inner[0], ...fields]) : null;
}

function jsonEvent(object, trail, page, context) {
  const fields = keyed(object), title = TITLE_KEYS.map(key => wordsIn(fields.get(key), context)).find(Boolean);
  if (!title || !isTitle(title)) return null;
  const started = [...fields.keys()].some(key => START_KEY.test(key));
  const link = jsonLink(fields, title, page);
  // News, films and people also carry a title and a date; an event says when it starts or is called one.
  const called = EVENT_PATH.test(fold(`${trail} ${wordsIn(object.__typename ?? object._type ?? object.type, context)} ${pathOf(absolute(link, page.url))}`));
  if (!called && !(started && [...fields.keys()].some(key => END_KEY.test(key)))) return null;
  const moments = momentsIn(object, context);
  if (!moments.length) return null;
  const places = VENUE_KEYS.map(key => [].concat(fields.get(key) || [])[0]).filter(value => value && typeof value !== "boolean" && typeof value !== "number");
  const venue = places.map(value => wordsIn(value, context)).find(value => /\p{L}{2}/u.test(value));
  const place = keyed(places.filter(value => typeof value === "object").at(-1) || {}), geo = keyed(place.get("geo") || place.get("coordinates") || place.get("geolocation") || place.get("position") || {});
  const pick = (names, ...from) => from.flatMap(source => names.map(name => source.get(name))).find(value => ["string", "number"].includes(typeof value) && value !== "");
  const spans = moments.map(({ start, end }) => spanFields(...wholeDays(start, end, context))), days = [...new Set(spans.flatMap((span, index) => moments[index].start.dates || [span.starts_on]))].sort();
  const single = new Set(spans.map(span => span.time)).size === 1;
  const when = days.length > 1 && spans.every(span => !span.ends_on) ? { ...spans[0], starts_on: days[0], dates: days, time: single ? spans[0].time : null, end_time: single ? spans[0].end_time : null } : spans.at(0);
  const category = CATEGORY_KEYS.map(key => fields.get(key)).find(value => value && typeof value !== "boolean" && typeof value !== "number");
  return makeEvent({ ...when, title, url: link, venue, address: wordsIn(place.get("address") || place.get("street") || fields.get("address"), context), city: wordsIn(place.get("city") || fields.get("city"), context),
    lat: pick(["latitude", "lat"], geo, place, fields), lng: pick(["longitude", "lng", "lon", "long"], geo, place, fields), price: wordsIn(fields.get("price") ?? fields.get("cost"), context),
    categories: [].concat(category || []).map(value => wordsIn(value, context)).filter(value => value.length < 40),
    cancelled: fields.get("cancelled") === true || fields.get("is_cancelled") === true || /^(?:event)?(?:cancell?ed|postponed)$/i.test(wordsIn(fields.get("status"), context)), year_inferred: moments[0].start.inferred }, page);
}

function walkJson(value, page, context, trail = "", found = [], depth = 0) {
  if (!value || typeof value !== "object" || depth > 30 || found.length > MAX_EVENTS) return found;
  if (Array.isArray(value)) { value.forEach(item => walkJson(item, page, context, trail, found, depth + 1)); return found; }
  const event = jsonEvent(value, trail, page, context);
  if (event) { found.push(event); return found; }
  const before = found.length;
  for (const key of Object.keys(value)) walkJson(value[key], page, context, `${trail} ${key}`.slice(-60), found, depth + 1);
  // Only when nothing below it is an event of its own.
  const whole = found.length === before && unfolded(value), late = whole && jsonEvent(whole, trail, page, context);
  if (late) found.push(late);
  return found;
}

// Nuxt writes its data as one flat list where every value is the index of another.
function reviveNuxt(list) {
  if (!Array.isArray(list) || typeof list[0] !== "object") return null;
  const done = new Map();
  const revive = (index, depth) => {
    if (typeof index !== "number" || depth > 25) return null;
    if (done.has(index)) return done.get(index);
    const value = list[index];
    if (!value || typeof value !== "object") return value;
    if (Array.isArray(value)) {
      if (typeof value[0] === "string") return value.length === 2 && typeof value[1] === "number" ? revive(value[1], depth + 1) : value[1];
      const out = [];
      done.set(index, out);
      value.forEach(item => out.push(revive(item, depth + 1)));
      return out;
    }
    const out = {};
    done.set(index, out);
    for (const key of Object.keys(value)) out[key] = revive(value[key], depth + 1);
    return out;
  };
  return revive(0, 0);
}

function embeddedValues(page) {
  const values = [], stream = [];
  for (const { type, id, text } of page.scripts) {
    if (/ld\+json/i.test(type) || text.length < 40) continue;
    if (/json/i.test(type)) { const value = parseJson(text); values.push(/nuxt/i.test(id) ? reviveNuxt(value) : value); continue; }
    if (type && !/javascript|module/i.test(type)) continue;
    // Next.js sends its page as numbered lines of JSON inside pushed strings.
    const pushed = text.match(/^\s*self\.__next_f\.push\((\[[\s\S]*\])\)\s*;?\s*$/);
    if (pushed) { stream.push(parseJson(pushed[1])?.[1] || ""); continue; }
    const assigned = text.match(/^\s*(?:(?:var|let|const)\s+)?[\w.$]+(?:\[["'][\w-]+["']\])?\s*=\s*([[{][\s\S]*[\]}])\s*;?\s*$/);
    if (assigned) { values.push(parseJson(assigned[1])); continue; }
    // Sitevision, common among Swedish towns: AppRegistry.registerInitialState('id', {...});
    for (const call of text.split(/(?<=\))\s*;\s*(?=[\w.$]+\(\s*["'])/)) {
      const given = call.match(/^\s*[\w.$]+\(\s*(?:"[^"]*"|'[^']*')\s*,\s*([[{][\s\S]*[\]}])\s*\)\s*;?\s*$/);
      if (given) values.push(parseJson(given[1]));
    }
  }
  for (const line of stream.filter(part => typeof part === "string").join("").split(/\n(?=[0-9a-f]+:)/)) {
    const body = line.replace(/^[0-9a-f]+:/, "");
    if (/^[[{]/.test(body)) values.push(parseJson(body));
  }
  page.data.forEach(({ text }) => values.push(parseJson(text)));
  return values.filter(Boolean);
}

function readEmbedded(values, page, context, enough = 2) {
  const events = values.flatMap(value => walkJson(value, page, context));
  return events.length >= enough ? events : [];
}

// ---- RSS ----------------------------------------------------------------

function readFeed(body, page, context) {
  const tag = (item, names) => { const match = item.match(new RegExp(`<(?:[\\w-]+:)?(?:${names})(?:\\s[^>]*)?>([\\s\\S]*?)</`, "i")); return plain(match?.[1].replace(/<!\[CDATA\[|\]\]>/g, "")); };
  return (body.match(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi) || []).map(item => {
    const title = tag(item, "title"), start = readMoment(tag(item, "startdate|dtstart|start_date|event_date"), context);
    const facts = { title: titleWithoutDate(title, context), url: tag(item, "link") || item.match(/<link[^>]+href="([^"]+)"/i)?.[1], venue: tag(item, "location"), categories: [tag(item, "category|type")] };
    if (start) return makeEvent({ ...facts, ...spanFields(start, readMoment(tag(item, "enddate|dtend|end_date"), context)) }, page);
    // The publication date is never the event's date, so only printed words count.
    const read = [title, tag(item, "description|summary").slice(0, 300)].map(text => readDateText(withoutSaleDays(text, context), context)).find(value => value && !value.weak);
    return read ? makeEvent({ ...facts, ...read }, page) : null;
  }).filter(Boolean);
}

// ---- Repeated cards -----------------------------------------------------

const DATE_CLASS = /(?:^|[\s-])(?:dates?|datum|dato|datetime|time|times|when|tid|uhrzeit|zeit|termin|fecha|hora|horario|dia|jour|horaire|data|ora|giorno|dag|datetid|day|month|weekday|start|calendar|occurrence|period|schedule|startdate|enddate|day|year)(?:[\s-]|$)/;
const PUBLISHED = /(?:^|[\s-])(?:published|posted|updated|modified|entry-date|post-date|byline|deadline|datepublished|datemodified)(?:[\s-]|$)/;
const PUBLISHED_TEXT = /^(?:published|posted|updated|last updated|publicerad|uppdaterad|veroffentlicht|aktualisiert|stand|publie|mis a jour|publicado|actualizado|pubblicato|gepubliceerd|publiceret|publisert|julkaistu|objavljeno|opublikowano|zverejneno|掲載日|更新日|登録日)/;
const VENUE_CLASS = /(?:^|[\s-])(?:venue|location|place|plats|lieu|ort|sted|lugar|local|luogo|locatie|spielort|veranstaltungsort|prizorisce|lokacija|mjesto|miejsce|misto|mekan|hall|where|espace|sala|scene)(?:[\s-]|$)/;
const ADDRESS_CLASS = /(?:^|[\s-])(?:address|adress|adresse|direccion|morada|indirizzo|streetaddress)(?:[\s-]|$)/;
const PRICE_CLASS = /(?:^|[\s-])(?:price|prices|pris|preis|prix|precio|preco|prezzo|prijs|hinta|cena|cost|fee|fiyat)(?:[\s-]|$)/;
const CATEGORY_CLASS = /(?:^|[\s-])(?:category|categories|cat|tag|tags|genre|kategori|kategorie|categorie|categoria|type|topic|eyebrow|label|theme)(?:[\s-]|$)/;
const NOT_CATEGORY_CLASS = new RegExp(`${DATE_CLASS.source}|(?:^|[\\s-])(?:image|img|media|photo|picture|visuel|bild|foto|sr-only|visually-hidden)(?:[\\s-]|$)`);
const TITLE_CLASS = /(?:^|[\s-])(?:title|titel|titre|titulo|titolo|headline|heading|header|name|rubrik|naslov|naziv|otsikko|tytul|nazev|summary|ttl|tit)(?:[\s-]|$)/;
const NOT_TITLE_CLASS = /(?:^|[\s-])(?:excerpt|description|desc|text|intro|body|content|lead|teaser-text|button|btn|cta|more|readmore|subtitle|subtitulo|sup|sub|kicker|overline|author|organi[sz]er|status|badge|social|share|breadcrumbs?|pagination|menu|footer|filters?)(?:[\s-]|$)/;

const VENUE_LABEL = /^(?:venue|where|miesto(?: konania)?|misto konani|location|place|plats|lokal|equipement|var|ort|wo|veranstaltungsort|lieu|ou|lugar|donde|local|onde|luogo|dove|locatie|waar|sted|hvor|paikka|prizorisce|lokacija|kraj|kje|mjesto|miejsce|misto|kde|χωρος|mekan|yer|会場|場所|開催場所|開催地)\s*[::]?\s*/;
const PRICE_TEXT = /(?:\d[\d.,\s]*\s?(?:€|£|\$|kr\b|sek\b|nok\b|dkk\b|eur\b|chf\b|zl\b|kc\b|円|tl\b)|(?:€|£|\$|¥|(?<!\p{L})r)\s?\d)/u;
const FREE_TEXT = /^(?:free(?: entry| admission| event)?|gratis|fri entre|fritt intrade|eintritt frei|kostenlos|gratuit|entree libre|entrada libre|entrada (?:livre|gratuita)|gratuito|ingresso (?:libero|gratuito)|ilmainen|vapaa paasy|brezplacno|vstop prost|besplatno|wstep wolny|bezplatny|zdarma|vstup zdarma|ucretsiz|無料|入場無料)$/;

// Classes that differ from card to card (post-123, odd) would hide that the cards are alike.
const signature = element => {
  const name = (element.attrs.class || "").split(/\s+/).find(value => value && !/\d{2,}|^(?:odd|even|first|last|active|current|is-|has-)/.test(value));
  return element.tag + (name ? `.${name}` : "");
};
function pathSignature(element) {
  // "card-text cat" and "card-text title" stand side by side in one card.
  const parts = [["", TITLE_CLASS, CATEGORY_CLASS, DATE_CLASS].findIndex(test => test && test.test(element.words))];
  for (let node = element, i = 0; node && i < 4; node = node.parent, i += 1) parts.push(signature(node));
  return parts.join("<");
}

const inside = (element, outer) => element.index >= outer.index && element.index <= outer.last;
const ancestorsOf = (element, stop) => { const out = []; for (let node = element; node && node !== stop?.parent; node = node.parent) out.push(node); return out; };

// "Go to page 2" leads to the same list.
function isPageTurn(href, page) {
  const url = absolute(href, page.url);
  return Boolean(url) && url.includes("?") && pathOf(url) === pathOf(page.url) && [...new URL(url).searchParams.keys()].some(key => PAGE_PARAM.test(key));
}

// A link in the middle of a sentence is a mention; the dates around it may belong to others.
function inProse(page, element) {
  const blockOf = node => { let block = node; while (block?.parent && (INLINE.has(block.tag) || ["a", "span"].includes(block.tag))) block = block.parent; return block; };
  const block = blockOf(element);
  let before = 0;
  for (let i = element.from; i > 0 && !page.breaks.has(i) && blockOf(page.runs[i - 1].owner) === block; i -= 1) before += page.runs[i - 1].text.trim().length;
  return before > 60;
}

// How many boxes of text an element holds: "Club | 165 m² | up to 250 guests" is three.
function piecesIn(page, element) {
  const boxOf = node => { let box = node; while (box !== element && INLINE.has(box.tag)) box = box.parent; return box; };
  let count = 0, last = null;
  for (let i = element.from; i < element.to; i += 1) {
    const box = boxOf(page.runs[i].owner);
    if (box !== last || page.breaks.has(i)) count += 1;
    last = box;
  }
  return count;
}

function titleGroups(page, context) {
  const groups = new Map(), owners = new Set(page.runs.map(run => run.owner));
  for (const element of page.elements) {
    if (element.skipped || element.to === element.from || element.to - element.from > 30) continue;
    const near = ancestorsOf(element).slice(0, 7), inLink = near.some(node => node.tag === "a" && node.attrs.href);
    const named = TITLE_CLASS.test(element.words);
    if (!HEADINGS.test(element.tag) && element.attrs.role !== "heading" && !named && !(owners.has(element) && inLink) && !(element.tag === "a" && element.attrs.href)) continue;
    const text = elementText(page, element);
    if (text.length > 200 || element.tag === "a" && isPageTurn(element.attrs.href, page) || inProse(page, element)) continue;
    const title = titleWithoutDate(text, context), key = pathSignature(element);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ element, title: isTitle(title) ? title : null, inLink });
  }
  return [...groups.values()].map(all => {
    // Several titles that are only a weekday are the squares of a month, not events.
    const squares = all.filter(member => member.title && isOnlyDay(member.title, context));
    if (squares.length > 3) squares.forEach(member => { member.title = null; });
    const members = all.filter(member => member.title);
    if (!members.length || members.length < (all.length - (squares.length > 3 ? squares.length : 0)) * 0.5) return null;
    const { element } = members[0], near = [element, element.parent].filter(Boolean);
    const distinct = new Set(members.map(member => member.title)).size / members.length;
    const length = members.reduce((sum, member) => sum + member.title.length, 0) / members.length;
    let quality = 0.3 + 0.7 * distinct;
    if (HEADINGS.test(element.tag) || near.some(node => HEADINGS.test(node.tag))) quality *= 1.6;
    if (near.some(node => TITLE_CLASS.test(node.words))) quality *= 1.6;
    if (members[0].inLink || page.links.some(link => inside(link, element))) quality *= 1.2;
    // "card-text title" is the title among the texts of a card.
    if (NOT_TITLE_CLASS.test(TITLE_CLASS.test(element.words) ? element.words.replace(/(?<![\p{L}])(?:text|body|content)(?![\p{L}])/gu, "") : element.words)) quality *= 0.3;
    if ([VENUE_CLASS, CATEGORY_CLASS, DATE_CLASS, PRICE_CLASS].some(test => near.some(node => test.test(node.words) && !TITLE_CLASS.test(node.words)))) quality *= 0.3;
    // "Concert / Main hall / 20:30" is the line above the title.
    if (members.filter(member => findClocks(member.title, context).length).length > members.length / 2) quality *= 0.3;
    if (length < 9) quality *= 0.6;
    // "Festival / Season / Festival" over different links is the line above their names.
    if (length < 12 && distinct < 0.8) quality *= 0.5;
    if (length > 110) quality *= 0.5;
    // A link around a whole card reads as one long name: the name is a box inside it.
    if (members.filter(member => piecesIn(page, member.element) > 2).length > members.length / 2) quality *= 0.25;
    return { members, quality };
  }).filter(Boolean);
}

// The card of a title is the largest element around it that holds no other title of the group.
function addCards(group) {
  const { members } = group;
  const holdsOther = (outer, at) => [-1, 1].some(step => {
    for (let i = at + step; members[i] && inside(members[i].element, outer); i += step) if (members[i].title !== members[at].title) return true;
    return false;
  });
  const heights = members.map((member, at) => {
    let height = 0, node = member.element.parent;
    while (node?.parent && node.tag !== "body" && node.tag !== "main" && !holdsOther(node, at)) { height += 1; node = node.parent; }
    return height;
  });
  // The only event of a day would swallow the whole day section; the usual height tells the card.
  const count = new Map();
  heights.forEach(height => count.set(height, (count.get(height) || 0) + 1));
  const usual = [...count].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
  const limit = members.length === 1 ? Math.min(usual, 4) : usual;
  members.forEach((member, at) => {
    member.card = ancestorsOf(member.element)[Math.min(heights[at], limit)];
  });
}

// Text blocks of a stretch of the page: pieces with no gap between them belong together.
function blocksOf(page, from, to, top) {
  const blocks = [];
  for (let i = from; i < to; i += 1) {
    const run = page.runs[i];
    if (!run.gap && blocks.length) { blocks.at(-1).text += run.text; continue; }
    blocks.push({ text: run.text, at: i, near: ancestorsOf(run.owner, top).slice(0, 5) });
  }
  return blocks.map(block => ({ ...block, text: tidy(block.text) })).filter(block => block.text
    && !block.near.slice(0, 3).some(node => PUBLISHED.test(node.words)) && !PUBLISHED_TEXT.test(fold(block.text)));
}

// "Height (metres):" and then "3.1" is a room's ceiling, not the third of January.
const MEASURE = /(?<!\p{L})(?:height|width|length|depth|ceiling|floor area|room size|hohe|breite|lange|raumgrosse|flache|hojd|takhojd|bredd|langd|yta|hoyde|hojde|bredde|areal|hauteur|largeur|longueur|surface|superficie|altura|ancho|largura|altezza|larghezza)(?!\p{L})|\((?:m|m2|m²|sqm|metres?|meters?|sq\.? ?(?:m|ft)\.?)\)/u;
const ONLY_NUMBERS = /^\d+(?:[.,]\d+)*(?:\s?[x×/–-]\s?\d+(?:[.,]\d+)*)*\s?(?:m|m2|m²|sqm|metres?|meters?|ft)?\.?$/i;

// The same blocks for reading dates: without the days tickets are sold or booked.
function dateBlocks(page, from, to, top, context) {
  let above = null;
  const printed = blocksOf(page, from, to, top);
  return printed.filter((block, at) => !(at && ONLY_NUMBERS.test(block.text) && printed[at - 1].text.length < 60 && MEASURE.test(fold(printed[at - 1].text)))).map(block => {
    // "Book by:" and "On sale <time>…" may have their date in the next box.
    const lead = above && (/[::]$/.test(above.text) || block.near.includes(above.near[0])) ? `${above.text} ` : "";
    above = block;
    return { ...block, text: tidy(withoutSaleDays(lead + block.text, context).slice(lead.length)) };
  }).filter(block => /[^\s¦]/.test(block.text));
}

const JOINS = /^(?:[-–—~〜&+,]|(?:to|till|t\.o\.m|bis|au|al|a|tot|til|do|until|och|and|und|et|y|e|i)\s)|[-–—~〜&+,]$/i;
// "15" and "Jan" in boxes of their own are one date, two sentences are not.
function joinBlocks(blocks) {
  return blocks.reduce((text, { text: next }, index) => {
    if (!index) return next;
    const last = blocks[index - 1].text;
    return text + (last.length <= 14 || next.length <= 14 || JOINS.test(next) || JOINS.test(last) ? " " : " ¦ ") + next;
  }, "");
}

function stampsIn(page, card, context) {
  const stamps = [];
  for (let i = card.index; i <= card.last; i += 1) {
    const { tag, attrs, words, parent } = page.elements[i];
    if (PUBLISHED.test(words) || PUBLISHED.test(parent?.words || "")) continue;
    // Some calendars list all days of a card as data-date="12 12 2026,03 01 2027,".
    for (const [, day, month, year] of (attrs["data-date"] || "").matchAll(/(?<!\d)(\d\d)[ ./-](\d\d)[ ./-](20\d\d)(?=,|$)/g)) {
      const stamp = readStamp(`${year}-${month}-${day}`, context);
      if (stamp) stamps.push(stamp);
    }
    const value = tag === "time" ? attrs.datetime : /startdate|enddate/i.test(attrs.itemprop || "") ? attrs.content || attrs.datetime : attrs["data-date"] || attrs["data-start"] || attrs["data-start-date"];
    const stamp = value && readStamp(value, context);
    if (stamp) stamps.push({ ...stamp, from: page.elements[i].from });
  }
  return stamps;
}

// A cinema prints each day and below it the hours of that day: the first hour of each.
function clocksOfDays(page, card, stamps, context) {
  const marks = stamps.filter(stamp => stamp.from !== undefined).sort((a, b) => a.from - b.from), clocks = {};
  marks.forEach((stamp, at) => {
    const next = marks.slice(at + 1).find(other => other.date !== stamp.date), text = page.runs.slice(stamp.from, Math.min(next?.from ?? card.to, card.to)).map(run => run.text).join(" ¦ ").slice(0, 1500);
    const found = [stamp.time, ...findClocks(text, context).filter(clock => !clock.doors).map(clock => clock.time)].filter(time => time && time !== "00:00").sort()[0];
    if (found && !(clocks[stamp.date]?.time <= found)) clocks[stamp.date] = { time: found, end_time: null };
  });
  return Object.keys(clocks).length ? clocks : null;
}

function stampFields(stamps) {
  const days = [...new Set(stamps.map(stamp => stamp.date))].sort();
  if (days.length > 2) return { starts_on: days[0], dates: days, ends_on: null, time: null, end_time: null };
  const first = stamps.find(stamp => stamp.date === days[0]), last = stamps.filter(stamp => stamp.date === days.at(-1)).at(-1);
  return spanFields(first, last === first ? null : last);
}

/**
 * A timetable has a column for each day, and the film is on where its column
 * has an hour. The days above empty columns are not days of the film. Null
 * when the card holds no such table.
 */
function timetable(page, card, context) {
  const clocks = {};
  let columns = 0;
  const rowsIn = (node, depth = 0) => node.kids.flatMap(kid => kid.tag === "tr" ? [kid] : depth < 2 && ["thead", "tbody"].includes(kid.tag) ? rowsIn(kid, depth + 1) : []);
  for (let i = card.index; i <= card.last; i += 1) {
    if (page.elements[i].tag !== "table") continue;
    const [head, ...rows] = rowsIn(page.elements[i]);
    const days = (head?.kids || []).map(cell => { const read = readDateText(elementText(page, cell), context); return read && !read.ends_on && !read.dates ? read.starts_on : null; });
    // "28/12" alone may be anything; three in a row are the days of a week.
    if (new Set(days.filter(Boolean)).size < 3 || !rows.length) continue;
    columns += days.length;
    for (const row of rows) row.kids.forEach((cell, at) => {
      const time = days[at] && findClocks(elementText(page, cell), context).map(clock => clock.time).sort()[0];
      if (time && !(clocks[days[at]]?.time <= time)) clocks[days[at]] = { time, end_time: null };
    });
  }
  return columns ? clocks : null;
}

// The printed date of a card: marked date boxes first, then short texts, then the title, then prose.
function cardDate(page, card, title, context) {
  const table = timetable(page, card, context), days = Object.keys(table || {}).sort();
  if (days.length === 1) return { starts_on: days[0], ends_on: null, dates: null, ...table[days[0]] };
  if (table) return days.length ? { starts_on: days[0], ends_on: null, dates: days, time: null, end_time: null, clocks: table } : null;
  const blocks = dateBlocks(page, card.from, card.to, card, context).filter(block => block.at < title.from || block.at >= title.to);
  const moved = blocks.filter(block => block.text.length <= 90).map(block => postponement(block.text, context)).find(Boolean);
  if (moved?.when) return moved.when;
  if (moved?.old) blocks.forEach(block => { if (block.text.endsWith(moved.old)) block.text = block.text.slice(0, -moved.old.length); });
  const isDate = block => Boolean(block) && block.near.some(node => node.tag === "time" || DATE_CLASS.test(node.words));
  // The "bis" and "–" around marked dates often stand outside the marking.
  const marked = blocks.filter((block, at) => isDate(block) || block.text.length <= 12 && JOINS.test(`${block.text} `) && (isDate(blocks[at + 1]) || isDate(blocks[at - 1])));
  const short = blocks.filter(block => block.text.length <= 90), long = blocks.filter(block => block.text.length > 90);
  const shortText = joinBlocks(short);
  let read = [joinBlocks(marked), shortText, elementText(page, title)].map(text => readOccasion(text.slice(0, 3000), context)).find(value => value && !value.weak)
    || readOccasion(shortText.slice(0, 3000), context);
  const stamps = stampsIn(page, card, context);
  if (!read || read.weak) {
    if (stamps.length) read = stampFields(stamps);
    else read ||= long.map(block => readOccasion(block.text.slice(0, 260), context)).find(value => value && !value.weak && !value.dates) || null;
  }
  if (!read) return null;
  if (read.year_inferred) {
    // "31 May" on a date tile and "31/05/2025" below it are the same day.
    const whole = findDates(shortText.slice(0, 3000), context).find(date => date.start && !date.inferred && date.start.slice(5) === read.starts_on.slice(5));
    if (whole) read = shiftYears(read, Number(whole.start.slice(0, 4)) - Number(read.starts_on.slice(0, 4)));
  }
  if (read.year_inferred) {
    const same = stamps.find(stamp => stamp.date.slice(5) === read.starts_on.slice(5));
    if (same) read = shiftYears(read, Number(same.date.slice(0, 4)) - Number(read.starts_on.slice(0, 4)));
  }
  if (read.ends_on && !read.held) {
    // "Every Friday" and the season often stand in boxes of their own.
    const held = heldOn(short.map(block => block.text).join(" ¦ ").slice(0, 3000), context);
    if (held) read = { ...read, held };
  }
  if (read.dates && !read.time && stamps.length > 1) read = { ...read, clocks: clocksOfDays(page, card, stamps, context) };
  const hasOneClock = () => new Set(findClocks(shortText, context).filter(clock => !clock.doors).map(clock => clock.time)).size === 1;
  if (!read.time && !read.dates && (read.held ? hasOneClock() : !read.ends_on)) read = { ...read, ...clockFields(shortText, context) };
  return onHeldDays(read);
}

function shiftYears(read, years) {
  const move = day => day && `${Number(day.slice(0, 4)) + years}${day.slice(4)}`;
  return { ...read, starts_on: move(read.starts_on), ends_on: move(read.ends_on), dates: read.dates?.map(move) || null, year_inferred: false };
}

function clockFields(text, context) {
  const clock = findClocks(text, context).find(value => !value.doors);
  return clock ? { time: clock.time, end_time: clock.endTime || null } : {};
}

// "Januari 2027" above a list gives month and year to the days below it.
function monthMarkers(page, context) {
  const markers = [];
  for (const element of page.elements) {
    if (element.skipped || element.to === element.from || element.to - element.from > 3) continue;
    if (!HEADINGS.test(element.tag) && !/month|monat|mois|manad|maned|mese|kuukausi|mesec|header|heading|title/.test(element.words) && element.tag !== "caption") continue;
    const text = elementText(page, element);
    if (text.length > 40) continue;
    const month = findMonth(text, context);
    if (month) markers.push({ ...month, from: element.from });
  }
  return markers;
}

function pageMonth(page, context) {
  const heading = page.elements.find(element => element.tag === "h1" && !element.skipped);
  for (const text of [heading ? elementText(page, heading) : "", page.title, pathOf(page.url).replace(/[/_-]+/g, " ")]) {
    const month = text && text.length < 200 ? findMonth(text, context) : null;
    if (month?.year) return month;
  }
  return null;
}

// "New Year's Eve at the club, 31.12. from 21 h, buy tickets" is one link, and
// one event: it does not date what stands below it.
const holdsLink = (page, element) => page.links.some(link => inside(link, element) || inside(element, link));

// One day printed above a run of cards: "Fredag 15 januari".
function headingDate(page, card, holdsTitle, context, seen) {
  const isAdvert = kid => holdsLink(page, kid) && (titleWithoutDate(elementText(page, kid), context).match(/\p{L}{3,}/gu) || []).length > 3;
  for (let node = card, level = 0; node?.parent && level < 5; node = node.parent, level += 1) {
    const { kids } = node.parent;
    for (let i = kids.indexOf(node) - 1, steps = 0; i >= 0 && steps < 200; i -= 1, steps += 1) {
      const kid = kids[i];
      if (kid.skipped || kid.to === kid.from || holdsTitle(kid)) continue;
      if (kid.to - kid.from > 12) return null;
      if (isAdvert(kid)) continue;
      if (!seen.has(kid)) {
        const text = joinBlocks(dateBlocks(page, kid.from, kid.to, kid, context));
        seen.set(kid, text.length <= 90 ? readDateText(text, context) : null);
      }
      const read = seen.get(kid);
      if (read && !read.weak) return read.ends_on || read.dates ? null : read;
    }
  }
  return null;
}

function findDatesOfGroup(page, group, contextAt) {
  const { members } = group;
  const seen = new Map(), known = new Map();
  const holdsTitle = outer => {
    if (!known.has(outer)) known.set(outer, members.some(member => inside(member.element, outer)));
    return known.get(outer);
  };
  // Hundreds of equal links may share one box as large as the page: it is read once.
  const read = new Map();
  members.forEach(member => {
    if (!read.has(member.card)) read.set(member.card, cardDate(page, member.card, member.element, contextAt(member.card.from)));
    member.when = read.get(member.card);
  });
  const missing = members.filter(member => !member.when);
  if (!missing.length) return;
  const above = missing.map(member => headingDate(page, member.card, holdsTitle, contextAt(member.card.from), seen));
  // A flat list prints title, date, title, date with no box around each pair. Where other
  // cards hold their own date, the date after a title belongs to the next card.
  const flat = members.length > 1 && missing.length === members.length;
  const after = missing.map(member => {
    const next = members[members.indexOf(member) + 1], outer = member.card.parent;
    let to = Math.min(next ? next.card.from : outer.to, outer.to, member.card.to + 4);
    // Another heading or link on the way is the next entry, and so is its date.
    for (let i = member.card.to; i < to; i += 1) if (ancestorsOf(page.runs[i].owner, outer).some(node => node.tag === "a" || HEADINGS.test(node.tag))) to = i;
    const read = flat && to > member.card.to ? readDateText(joinBlocks(dateBlocks(page, member.card.to, to, outer, contextAt(0))), contextAt(member.card.from)) : null;
    return read && !read.weak ? { ...read, stop: to } : null;
  });
  const better = above.filter(Boolean).length >= after.filter(Boolean).length ? above : after;
  missing.forEach((member, at) => {
    member.when = better[at];
    if (better[at]?.stop) member.stop = better[at].stop;
    else if (better[at] && !better[at].time) member.when = { ...better[at], ...clockFields(joinBlocks(dateBlocks(page, member.card.from, member.card.to, member.card, contextAt(0)).filter(block => block.text.length <= 90)), contextAt(0)) };
  });
}

// The link of a card. An address that several cards share is a category, not the event.
// The whole host: a cinema at majorcineplex.com is not x.com.
const SHARED_TO = /^https?:\/\/(?:[^/?#]*\.)?(?:facebook|twitter|x|instagram|google|pinterest|linkedin|whatsapp)\.com(?=[/:?#]|$)|\/\/(?:[^/?#]*\.)?maps\.|\.ics|ical=/i;
function cardLink(page, { element, card, title, isShared = () => false }) {
  const own = ancestorsOf(element).slice(0, 8).find(node => node.tag === "a" && node.attrs.href) || page.links.find(link => inside(link, element));
  const isPage = link => { const url = absolute(link.attrs.href, page.url); return url && !/\.(?:jpe?g|png|gif|webp|pdf|ics)(?:$|\?)/i.test(url); };
  if (own && isPage(own) && !isShared(own)) return own.attrs.href;
  const links = page.links.filter(link => inside(link, card) && isPage(link) && !isShared(link) && !/^#/.test(link.attrs.href)
    && ![VENUE_CLASS, CATEGORY_CLASS].some(test => test.test(link.words)) && !SHARED_TO.test(absolute(link.attrs.href, page.url) || ""));
  // A ticket shop linked from the card is not where the event was read.
  const here = links.filter(link => sameSite(absolute(link.attrs.href, page.url), page.url));
  // The names on the bill come before the link to the evening itself.
  return (here.find(link => !isPerson(pathOf(absolute(link.attrs.href, page.url)))) || here[0] || (own && isPage(own) ? own : null))?.attrs.href || linkByName(page, title);
}

// A card may print its place larger than its name: when the address spells the
// link's own title and not the text chosen, the title is the name.
function namedByLink(page, title, href) {
  const words = text => titleKey(text).split(" ");
  const slug = words(pathOf(absolute(href, page.url)).split("/").filter(Boolean).at(-1) || "");
  const spelled = text => { const own = new Set(words(text)); return slug.filter(word => own.has(word)).length / slug.length; };
  if (slug.length < 2 || spelled(title) >= 0.5) return null;
  return page.links.filter(link => link.attrs.href === href && link.attrs.title).map(link => tidy(link.attrs.title)).find(name => isTitle(name) && spelled(name) >= 0.7) || null;
}

// A slider may keep its links apart from its titles; the address then spells the title.
function linkByName(page, title) {
  const words = new Set(titleKey(title).split(" "));
  return page.links.find(({ attrs }) => {
    const url = absolute(attrs.href, page.url), slug = sameSite(url, page.url) ? fold(pathOf(url).split("/").filter(Boolean).at(-1) || "").split("-") : [];
    return slug.length >= 3 && slug.length >= words.size * 0.7 && slug.every(word => words.has(word));
  })?.attrs.href || null;
}

function shareLinks(page, { members }) {
  const uses = new Map();
  for (const { element, card, title } of members) {
    for (const link of page.links) if (inside(link, card) || inside(element, link)) uses.set(link.attrs.href, (uses.get(link.attrs.href) || new Set()).add(title));
  }
  const isShared = link => uses.get(link.attrs.href)?.size > 1;
  members.forEach(member => { member.isShared = isShared; });
}

// A card that leads to another list ("Highlights in January" to /events/) is a signpost.
const isList = (path, page) => path !== pathOf(page.url) && path.length > 1 && (pathOf(page.url).startsWith(path.replace(/\/?$/, "/")) || CALENDAR_CORE.test(fold(path.split("/").filter(Boolean).at(-1) || "")));
const LODGING = /[?&]check-?in=/i;
// The cast below a performance: a list of names with pages of their own.
const PERSON_PATH = /\/(?:acts?|kuenstler(?:innen)?|kunstler(?:innen)?|artists?|artistes?|artistas?|artisti|people|persons?|personen|personer|cast|ensemble|besetzung|mitwirkende|medverkande|konstnarer|skadespelare|actors?|performers?|musicians?|musiker|interpretes?|composers?|komponister|speakers?|directors?|regisseure?|equipe|team)\/[^/]+/;
const isPerson = path => PERSON_PATH.test(fold(path));
const isNews = path => (NEWS_PATH.test(path) || /\/20\d\d\/\d\d(?:\/\d\d)?\//.test(path)) && !EVENT_PATH.test(path);

const KIND_THEN_HOUSE = /^(\p{L}[\p{L}&/, ]{2,28}?)\s+·\s+(.{3,120})$/u;
const KINDS = /^(?:arts?|culture|community|workshops?|wellness|outdoors|heritage|gallery|bars|kultur|cultura|culture et loisirs|comunidad)$/;
const isKind = text => KINDS.test(fold(text)) || categoryOf({ title: text }) !== "other";

function cardFacts(page, member, context) {
  const { card, element } = member;
  const blocks = blocksOf(page, card.from, member.stop || card.to, card).filter(block => block.at < element.from || block.at >= element.to);
  const named = (test, max, avoid) => {
    for (let i = card.index; i <= card.last; i += 1) {
      const node = page.elements[i];
      if (node.skipped || !(test.test(node.words) || test === ADDRESS_CLASS && node.tag === "address") || avoid?.test(node.words) || node.to === node.from || inside(element, node) || inside(node, element)) continue;
      const text = labelled(elementText(page, node).replace(/^[\s,|·•@:-]+|[\s,|·•-]+$/g, ""), page.runs[node.from].text);
      // "Location icon" is the name of a picture.
      if (text && text.length <= max && !/ icon$/i.test(text)) return text;
    }
    return null;
  };
  const labelled = (text, first) => { const label = tidy(first); return label.length < text.length && fold(label).replace(VENUE_LABEL, "") === "" ? text.slice(label.length).trim() : text; };
  const notDate = text => { const bare = text && titleWithoutDate(text, context); return bare && /\p{L}{2}/u.test(bare) && !findClocks(bare, context).length && !isButtonText(bare) ? bare : null; };
  let venue = named(VENUE_CLASS, 200);
  if (!venue) {
    const at = blocks.findIndex(block => { const label = fold(block.text).match(VENUE_LABEL); return label && (/[::]\s*$/.test(label[0]) || label[0].trim().length === block.text.length && blocks[blocks.indexOf(block) + 1]?.text.length < 100); });
    if (at >= 0) venue = blocks[at].text.slice(fold(blocks[at].text).match(VENUE_LABEL)[0].length) || blocks[at + 1]?.text;
  } else venue = venue.slice(fold(venue).match(VENUE_LABEL)?.[0].match(/[::]\s*$/) ? fold(venue).match(VENUE_LABEL)[0].length : 0);
  const category = named(CATEGORY_CLASS, 60, NOT_CATEGORY_CLASS);
  // "Food & drink · Novotel Nimman": the kind and the house on one line.
  const line = !venue && !category && blocks.map(block => KIND_THEN_HOUSE.exec(block.text)).find(found => found && (isKind(found[1]) && notDate(found[2])));
  if (line) venue = line[2].replace(/\s+·\s+/g, ", ");
  const isPrice = text => text && !findDates(text, context).length && (PRICE_TEXT.test(fold(text)) || FREE_TEXT.test(fold(text)) || /^[\d\s.,–-]+$/.test(text)) ? text : null;
  const price = isPrice(named(PRICE_CLASS, 60)) || blocks.map(block => block.text).find(text => text.length <= 60 && !/^[\d\s.,–-]+$/.test(text) && isPrice(text));
  return { venue: notDate(venue), address: notDate(named(ADDRESS_CLASS, 200)), price,
    categories: category && notDate(category) && !isPrice(category) ? category.split(/\s*[,/|•·]\s*/) : line ? [line[1]] : [], cancelled: blocks.some(block => block.text.length <= 40 && (isCancelled(block.text) || postponement(block.text, context)?.cancelled)) };
}

// A calendar's square says "Tue 29" and its link fairfly-20270629-2000: the link
// knows the month. It must name one day to come, with the same number.
function dayInLink(when, url, today) {
  if (!when.year_inferred || when.ends_on || !url) return when;
  const named = [...new Set([...url.matchAll(/(?<!\d)(20\d\d)([-_/]?)(0[1-9]|1[0-2])\2(0[1-9]|[12]\d|3[01])(?!\d)/g)].map(([, year, , month, day]) => `${year}-${month}-${day}`))];
  const same = day => day.slice(8) === named[0].slice(8);
  return named.length === 1 && named[0] >= today && (when.dates || [when.starts_on]).every(same) ? { ...when, starts_on: named[0], dates: null, year_inferred: false } : when;
}

// A list with nothing in the coming months is an old one: "6 June" was last summer.
function withoutStale(events, today) {
  const soon = addDays(today, 120), alive = events.some(event => event.starts_on <= soon && (event.ends_on || event.dates?.at(-1) || event.starts_on) >= today);
  return alive ? events : events.filter(event => !event.year_inferred || event.year_sure);
}

// Japanese calendars often close every title with its place: "Concert【Rohm Theatre】".
function venueInTitles(events) {
  const placeOfTitle = event => event.title.match(/\S【([^】]{2,60})】$/)?.[1];
  const places = events.map(placeOfTitle).filter(Boolean);
  if (places.length < 5 || places.length < events.length * 0.6) return events;
  return events.map(event => event.venue || !placeOfTitle(event) ? event : { ...event, venue: placeOfTitle(event) });
}

// "Ades Zabel Company:" and "Happy 2027" with one link and one hour are the two
// lines of one name.
function joinTwoLines(events) {
  const slot = event => [withoutHash(event.url), event.starts_on, event.ends_on, event.dates?.join(), event.time].join("|");
  const lead = new Map(events.filter(event => event.own_url && /[:–-]\s*$/.test(event.title)).map(event => [slot(event), event]));
  const second = new Map(events.filter(event => lead.has(slot(event)) && !/[:–-]\s*$/.test(event.title)).map(event => [slot(event), event]));
  return events.filter(event => second.get(slot(event)) !== event || !lead.has(slot(event))).map(event => {
    const next = lead.get(slot(event)) === event && second.get(slot(event)), name = event.title.replace(/\s*[:–-]\s*$/, "");
    if (!next) return name.length > 2 ? { ...event, title: name } : event;
    return { ...event, title: titleKey(next.title).includes(titleKey(name)) ? next.title : `${name}: ${next.title}`, venue: event.venue || next.venue, price: event.price || next.price };
  });
}

function readCards(page, context) {
  const markers = monthMarkers(page, context), whole = pageMonth(page, context);
  const contextAt = from => ({ ...context, heading: markers.filter(marker => marker.from <= from).at(-1) || whole });
  const groups = titleGroups(page, context).filter(group => group.members.length > 1 || group.quality > 2);
  for (const group of groups) {
    addCards(group);
    findDatesOfGroup(page, group, contextAt);
    group.dated = group.members.filter(member => member.when);
    shareLinks(page, group);
    group.dated = group.dated.filter(member => {
      const url = absolute(cardLink(page, member), page.url), path = pathOf(url);
      return !isNews(path) && !isList(path, page) && !LODGING.test(url || "");
    });
    const news = group.members.filter(member => member.when).length - group.dated.length;
    group.score = news > group.dated.length ? 0 : group.dated.length * group.quality;
  }
  const linksOf = group => group.dated.map(member => pathOf(absolute(cardLink(page, member), page.url)));
  const isCast = group => { const paths = linksOf(group); return paths.filter(isPerson).length > paths.length / 2; };
  const casts = groups.filter(group => group.score > 0 && isCast(group));
  if (casts.length && groups.some(group => group.score > 0 && !casts.includes(group) && linksOf(group).some(path => path && path !== pathOf(page.url)))) casts.forEach(group => { group.score = 0; });
  // The best group explains its cards; weaker groups may only add cards of their own.
  const taken = [], events = [], linked = new Map();
  const free = card => !taken.some(other => inside(card, other) || inside(other, card));
  for (const group of groups.filter(value => value.score > 0).sort((a, b) => b.score - a.score)) {
    const members = group.dated.filter(member => free(member.card));
    if (members.length < Math.max(group.members.length > 1 ? 2 : 1, group.members.length * 0.25)) continue;
    for (const member of members) {
      const url = cardLink(page, member), name = url && namedByLink(page, member.title, url), facts = cardFacts(page, member, context);
      const event = makeEvent({ ...facts, ...dayInLink(member.when, url, context.today), title: name || member.title, venue: facts.venue || (name && member.title), url }, page);
      // A section heading that borrows the address of an event already read is not another event.
      const known = event?.own_url && linked.get(event.url);
      if (!event || known && known.group !== group && known.title !== event.title) continue;
      linked.set(event.url, { group, title: event.title });
      events.push(event);
    }
    taken.push(...members.map(member => member.card));
  }
  return venueInTitles(withoutStale(joinTwoLines(events), context.today));
}

// ---- Merging ------------------------------------------------------------

const titleKey = title => fold(title).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
function sameTitle(left, right) {
  const a = titleKey(left), b = titleKey(right);
  if (a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return short.length >= 8 && ` ${long} `.includes(` ${short} `);
}
const daysOf = event => event.dates || [event.starts_on];
const covers = (event, day) => event.ends_on ? event.starts_on <= day && day <= event.ends_on : daysOf(event).includes(day);

function isSameEvent(known, event) {
  // One evening called off is not the end of a whole series.
  if (known.cancelled !== event.cancelled && (known.ends_on !== event.ends_on || daysOf(known).join() !== daysOf(event).join())) return false;
  const sameLink = known.own_url && event.own_url && withoutHash(known.url) === withoutHash(event.url);
  if (!sameLink && !sameTitle(known.title, event.title)) return false;
  if (daysOf(event).some(day => covers(known, day)) || daysOf(known).some(day => covers(event, day))) return !known.time || !event.time || known.time === event.time || known.written?.time === event.time || known.ends_on !== null;
  return known.written?.date === event.starts_on && known.written.date !== known.starts_on;
}

function fillFrom(known, event) {
  // The page prints the site's own clock; a stamp that agrees only digit for digit was not UTC.
  if (known.written && known.written.time === event.time && event.time !== known.time) Object.assign(known, { starts_on: known.written.date, time: event.time, end_time: event.end_time, written: null });
  for (const key of ["venue", "address", "city", "price"]) known[key] ??= event[key];
  if (known.lat === null) Object.assign(known, { lat: event.lat, lng: event.lng });
  if (!known.time && !known.ends_on && !known.dates && !event.dates && known.starts_on === event.starts_on) Object.assign(known, { time: event.time, end_time: event.end_time });
  if (!known.ends_on && !known.dates && event.ends_on && event.starts_on === known.starts_on) Object.assign(known, { ends_on: event.ends_on, time: null, end_time: null });
  if (known.ends_on && !event.ends_on) (known.sessions ||= []).push(...daysOf(event));
  if (!known.own_url && event.own_url) Object.assign(known, { url: event.url, own_url: true });
  if (!known.categories.length) known.categories = event.categories;
  known.cancelled ||= event.cancelled;
}

function mergeLayers(layers) {
  const merged = [];
  for (const layer of LAYERS) {
    // Only events of richer layers are candidates; siblings in one layer are compared later.
    const known = merged.slice(), byWord = new Map();
    for (const event of known) for (const word of new Set([titleKey(event.title).split(" ")[0], ...titleKey(event.title).split(" "), withoutHash(event.url)])) byWord.set(word, [...(byWord.get(word) || []), event]);
    for (const event of layers[layer] || []) {
      const near = new Set([withoutHash(event.url), ...titleKey(event.title).split(" ")].flatMap(word => byWord.get(word) || []));
      const match = [...near].find(value => isSameEvent(value, event));
      if (match) fillFrom(match, event);
      else merged.push({ ...event, layer });
    }
  }
  // Several printed days inside a long range are its real sessions.
  for (const event of merged) {
    const days = [...new Set(event.sessions || [])].sort();
    if (event.ends_on && days.length > 1) Object.assign(event, { starts_on: days[0], ends_on: null, dates: days });
  }
  return merged;
}

const languageIn = url => pathOf(url).match(/^\/([a-z]{2})(?:-[a-z]{2})?\//)?.[1] || "";
// A site in four languages lists the same evening four times; the page's own language stays.
function withoutTranslations(events, page) {
  const slot = event => [event.starts_on, event.ends_on, event.dates?.join(), event.time, event.end_time, titleKey(event.venue || ""), hostOf(event.url)].join("|");
  const slots = new Map();
  for (const event of events) if (event.venue && event.own_url && languageIn(event.url)) slots.set(slot(event), (slots.get(slot(event)) || new Set()).add(languageIn(event.url)));
  const wanted = [languageIn(page.url), ...(page.reading?.languages || [])].filter(Boolean);
  return events.filter(event => {
    const languages = event.venue && event.own_url && slots.get(slot(event)), mine = languages && languageIn(event.url);
    return !mine || languages.size < 2 || mine === (wanted.find(language => languages.has(language)) || [...languages][0]);
  });
}

const richness = event => ["venue", "address", "price", "lat", "time", "end_time"].filter(key => event[key] !== null).length + (event.own_url ? 3 : 0);

// The same event listed once per day becomes one event with several days.
function joinOccurrences(events) {
  const groups = new Map();
  for (const event of events) {
    const key = [event.cancelled, titleKey(event.title), event.ends_on ? `${event.starts_on}/${event.ends_on}` : `at ${event.time || ""}`].join("|");
    const same = (groups.get(key) || []).find(other => !other.venue || !event.venue || titleKey(other.venue) === titleKey(event.venue));
    if (!same) { groups.set(key, [...(groups.get(key) || []), event]); continue; }
    const days = [...new Set([...daysOf(same), ...daysOf(event)])].sort();
    if (richness(event) > richness(same)) Object.assign(same, { ...event, starts_on: same.starts_on });
    if (!same.ends_on) Object.assign(same, { starts_on: days[0], dates: days.length > 1 ? days : null, year_inferred: same.year_inferred || event.year_inferred });
  }
  return withoutCancelled([...groups.values()].flat());
}

// A session called off is listed on its own, so its day leaves the event it belongs to.
function withoutCancelled(events) {
  const off = events.filter(event => event.cancelled);
  return events.map(event => {
    const calledOff = event.cancelled ? [] : off.filter(other => titleKey(other.title) === titleKey(event.title)
      && (!other.venue || !event.venue || titleKey(other.venue) === titleKey(event.venue)) && (!other.time || !event.time || other.time === event.time));
    if (!calledOff.length || event.ends_on) return event;
    const days = daysOf(event).filter(day => !calledOff.some(other => covers(other, day)));
    return days.length ? { ...event, starts_on: days[0], dates: days.length > 1 ? days : null } : null;
  }).filter(Boolean);
}

// "Fairs" linking to /fairs/ above /fairs/wedding-day and /fairs/food is a heading.
function withoutHeadings(events) {
  const paths = events.map(event => hostOf(event.url) + pathOf(event.url).replace(/\/$/, ""));
  return events.filter((event, at) => !event.own_url || paths.filter(path => path.startsWith(`${paths[at]}/`)).length < 2);
}

function upcoming(event, today) {
  if (event.ends_on) return event.ends_on >= today && daysBetween(event.starts_on, event.ends_on) <= MAX_RUN_DAYS ? event : null;
  const days = daysOf(event).filter(day => day >= today).slice(0, MAX_DATES);
  return days.length ? { ...event, starts_on: days[0], dates: days.length > 1 ? days : null } : null;
}

const publicEvent = ({ own_url, written, layer, sessions, year_sure, ...event }) => ({ ...event, end_time: event.time ? event.end_time : null });

// ---- Links to follow ----------------------------------------------------

const NEXT_WORDS = /^(?:(?:show|load|view) more(?: events)?|next(?: page| events)?|older|nasta(?: sida)?|visa fler(?: evenemang)?|ladda fler|nachste(?: seite)?|weiter|mehr laden|(?:page )?suivante?|voir plus|siguiente|cargar mas|seguent|proxim[oa]|seguinte|successiv[oa]|avanti|volgende|naeste|neste|seuraava|naslednja|naprej|sljedeca|nastepna|dalsi|επομενη|sonraki|次へ?|次の.*|›|»|→|>|>>)$/;
const PAGE_PARAM = /^(?:page|paged|p|pg|pagina|side|sida|seite|sivu|strana|stranka|strona|sayfa|offset|start|page_no|pagenum)$/i;

function nextLink(page) {
  const rel = value => /(?:^|\s)next(?:\s|$)/i.test(value || "");
  const usable = href => { const url = absolute(href, page.url); return url && hostOf(url) === hostOf(page.url) && withoutHash(url) !== withoutHash(page.url) ? url : null; };
  const declared = [...page.heads.filter(head => head.tag === "link" && rel(head.rel)), ...page.links.map(link => link.attrs).filter(attrs => rel(attrs.rel))];
  // Themes also declare the next article; only the same list counts.
  const here = new URL(page.url), section = here.pathname.split("/").slice(0, 2).join("/");
  const listed = declared.map(({ href }) => usable(href)).find(href => href && new URL(href).pathname.startsWith(section) && /\d/.test(href.slice(here.origin.length)));
  if (listed) return listed;
  // Page 3 follows page 2 when the page links to it by number.
  const key = [...here.searchParams.keys()].find(name => PAGE_PARAM.test(name));
  const numbered = page.links.map(link => usable(link.attrs.href)).filter(Boolean).find(href => {
    const url = new URL(href), name = key || [...url.searchParams.keys()].find(value => PAGE_PARAM.test(value) && !/^(?:p|offset|start)$/i.test(value));
    if (name && url.pathname === here.pathname) return Number(url.searchParams.get(name)) === Number(here.searchParams.get(name) || (url.searchParams.get(name) === "2" ? 1 : NaN)) + 1;
    const pageOf = path => Number(path.match(/\/(?:page|seite|sida|pagina)\/(\d+)\/?$/)?.[1] || 1), stem = path => path.replace(/\/(?:page|seite|sida|pagina)\/\d+\/?$/, "").replace(/\/$/, "");
    return pageOf(url.pathname) === pageOf(here.pathname) + 1 && stem(url.pathname) === stem(here.pathname);
  });
  if (numbered) return numbered;
  const worded = page.links.find(link => link.to - link.from < 6 && NEXT_WORDS.test(fold(linkText(link, page))) && !/slick|swiper|carousel|month/.test(link.words) && usable(link.attrs.href)
    && pathOf(absolute(link.attrs.href, page.url)).startsWith(section.toLowerCase()));
  return worded ? usable(worded.attrs.href) : null;
}

const CALENDAR_CORE = /^(?:calendar|calendars|kalender|kalendar|kalendarium|koledar|agenda|events?|event-?calendar|evenemang|evenemangskalender|veranstaltungen|veranstaltungskalender|spielplan|programm?e?|eventos|eventi|whats-?on|what-s-on|cartelera|dogodki|prireditve|calendario|calendrier|programacao|programacion|evenementen|tapahtumat|wydarzenia|repertuar|akce|etkinlikler|esdeveniments|(?:det|hvad)-?sker|(?:det|hva)-?skjer|film-?programm?|kino-?programm?|show-?times|イベント|公演|εκδηλωσεις)$/;
const NOT_CALENDAR = /(?:login|logga|account|cart|varukorg|privacy|cookie|archive|arkiv|past|skapa|lagg-till|add-|create|editor|kongres|congress|vuxenutbildning|tidigare|vergangen|submit|tipsa|melde|press|jobb?|career|kontakt|contact|hyra|rent|hire|mieten|location-de|conference|meeting|wedding|newsletter|nyhetsbrev|\.(?:pdf|jpe?g|png|ics)$|\/feed\/?$|\/(?:tag|author)\/)/i;

function calendarLinks(page) {
  const scores = new Map(), languageOf = path => path.match(/^\/([a-z]{2})(?:-[a-z]{2})?(?=\/|$)/)?.[1] || "";
  // A first page without a language in its address speaks the one most of its links lead to.
  const spoken = page.links.map(link => languageOf(pathOf(absolute(link.attrs.href, page.url)))), most = [...Map.groupBy(spoken, language => language)].sort((a, b) => b[1].length - a[1].length)[0]?.[0];
  const here = languageOf(pathOf(page.url)) || most || "";
  for (const link of page.links) {
    const url = absolute(link.attrs.href, page.url);
    if (!url || !sameSite(url, page.url) || withoutHash(url) === withoutHash(page.url)) continue;
    const at = new URL(url), path = fold(pathOf(url)), parts = path.split("/").filter(Boolean), said = fold(linkText(link, page)), core = CALENDAR_CORE.test((parts.at(-1) || "").replace(/\.\w+$/, ""));
    // "Read about earlier and coming events at ..." is a note on a link that leads to /events.
    const text = said.length > 60 && core ? "" : said;
    if (NOT_CALENDAR.test(path) || /[?&](?:ical|outlook-ical)=/i.test(url) || [...at.searchParams.keys()].some(key => PAGE_PARAM.test(key)) || text.length > 60 || parts.length > 6) continue;
    const last = (parts.at(-1) || "").replace(/\.\w+$/, "");
    let score = 0;
    if (core) score += 5;
    else if (EVENT_PATH.test(last)) score += last.split("-").length <= 2 ? 3 : 0.5;
    if (CALENDAR_CORE.test(text.replace(/\s+/g, "-"))) score += 4;
    else if (EVENT_PATH.test(text) || EVENT_PATH.test(text.replace(/\s+/g, "-"))) score += text.split(" ").length <= 4 ? 2 : 0.5;
    // A dated or numbered address is one event or one page of the same list.
    if (/\d{3,}/.test(last) || parts.length > 1 && parts.slice(0, -1).some(part => CALENDAR_CORE.test(part)) && !CALENDAR_CORE.test(last)) score -= 3;
    if ([...at.searchParams].length) score -= [...at.searchParams.values()].some(value => /^20[23]\d(?:-\d\d)*$/.test(value)) ? 1.5 : 3.5;
    // The same list in another language gives the same events again.
    if (languageOf(path) !== here && (languageOf(path) || here)) score -= 4;
    score -= parts.length * 0.3;
    const clean = withoutHash(url);
    if (score >= 2 && score > (scores.get(clean)?.score ?? 0)) scores.set(clean, { score, url: url.replace(/#.*$/, "") });
  }
  // /en/event/ beside /sv/event/ is one calendar.
  const tail = url => { const path = pathOf(url), language = languageOf(path); return language ? path.replace(/^\/[^/]+/, "") : path; };
  const best = [...scores.values()].sort((a, b) => b.score - a.score);
  return best.filter(({ url }, at) => !languageOf(pathOf(url)) || !best.slice(0, at).some(other => tail(other.url) === tail(url))).slice(0, 6).map(value => value.url);
}

function tribeInterface(page) {
  const declared = page.heads.find(head => /\/wp-json\/tribe\/events\/v1/.test(head.href || ""))?.href;
  const used = declared || page.scripts.some(script => /tribe\/events\/v1|tribe-events/.test(script.text)) || page.elements.some(element => /tribe-events/.test(element.words));
  if (!used) return null;
  const root = page.heads.find(head => /api\.w\.org/.test(head.rel || ""))?.href || declared?.replace(/tribe\/events\/v1.*$/, "");
  return absolute(root ? `${root.replace(/\/?$/, "/")}tribe/events/v1/events` : "/wp-json/tribe/events/v1/events", page.url);
}

function announcedFeeds(page) {
  const feeds = [tribeInterface(page)];
  const files = [];
  for (const { attrs } of [...page.heads.map(attrs => ({ attrs })), ...page.links]) {
    const url = absolute(String(attrs.href || "").replace(/^webcals?:/i, "https:"), page.url);
    if (!url || !sameSite(url, page.url)) continue;
    if (/text\/calendar/i.test(attrs.type || "") || /\.ics(?:$|\?)|[?&](?:ical|outlook-ical)=1|[?&]format=ical/i.test(url)) files.push(url);
    else if (/rss|atom/i.test(attrs.type || "") && EVENT_PATH.test(fold(`${attrs.title || ""} ${pathOf(url)}`)) && !/comment/i.test(url)) feeds.push(url);
  }
  // One calendar file per event is "add to my calendar", not the site's calendar.
  const distinct = [...new Set(files)];
  if (distinct.length <= 3) feeds.splice(1, 0, ...distinct);
  return [...new Set(feeds.filter(Boolean))].slice(0, 4);
}

// ---- The same calendar for other days -----------------------------------

const DATE_VALUES = [
  { test: /^\d{4}-\d\d-\d\d$/, print: day => day },
  { test: /^\d{4}\/\d\d\/\d\d$/, print: day => day.replace(/-/g, "/") },
  { test: /^20\d{6}$/, print: day => day.replace(/-/g, "") },
  { test: /^\d\d\.\d\d\.\d{4}$/, print: day => day.split("-").reverse().join(".") },
];
const FORMATS = [[/^(?:yyyy|jjjj|aaaa|åååå)-mm-(?:dd|tt|jj)$/i, 0], [/^(?:dd|tt|jj)\.mm\.(?:yyyy|jjjj|aaaa)$/i, 3]];
const FROM_NAME = /(?:^|[^a-z])(?:from|start|begin|von|debut|desde|fra|min|after|od|inicio|startdate|fromdate|datefrom|datestart|start_?date)(?:[^a-z]|$)/i;
const TO_NAME = /(?:^|[^a-z])(?:to|end|until|bis|fin|hasta|til|max|before|do|enddate|todate|dateto|dateend|end_?date)(?:[^a-z]|$)/i;
const DATE_NAME = /date|datum|dato|day|dag|tag|fecha|jour|dia|giorno/i;
const paramWords = name => name.replace(/([a-z])([A-Z])/g, "$1_$2").replace(/[_\-[\].]+/g, " ");

// Sets the from and to fields (or the only field, for a single day). Null when unclear.
function setDates(fields, from, to, write) {
  const ends = field => TO_NAME.test(paramWords(field.name)), starts = field => FROM_NAME.test(paramWords(field.name));
  const first = fields.find(field => starts(field) && !ends(field)) || fields.find(starts), last = fields.find(field => ends(field) && field !== first);
  if (first && last) { write(first, first.print(from)); write(last, last.print(to)); return true; }
  if (fields.length !== 1 || from !== to) return false;
  write(fields[0], fields[0].print(from));
  return true;
}

const YEAR_NAME = /^(?:y|year|jahr|ar|annee|ano|anno|yyyy)$/i, MONTH_NAME = /^(?:m|month|monat|manad|mois|mes|mese|mm)$/i;

// A calendar that turns month by month: ?y=2027&m=1, ?month=2027-01, /2027/01/.
function monthLink(url, from, to) {
  if (from.slice(0, 7) !== to.slice(0, 7)) return null;
  const [year, month] = from.split("-"), entries = [...url.searchParams];
  const yearly = entries.find(([name, value]) => YEAR_NAME.test(name) && /^20\d\d$/.test(value)), monthly = entries.find(([name, value]) => MONTH_NAME.test(name) && /^\d{1,2}$/.test(value));
  const whole = entries.find(([, value]) => /^20\d\d-\d\d$/.test(value));
  if (yearly && monthly) {
    url.searchParams.set(yearly[0], year);
    url.searchParams.set(monthly[0], monthly[1][0] === "0" ? month : String(Number(month)));
  } else if (whole) url.searchParams.set(whole[0], `${year}-${month}`);
  else if (/\/20\d\d[-/]\d\d\/?$/.test(url.pathname)) url.pathname = url.pathname.replace(/\/20\d\d([-/])\d\d(\/?)$/, `/${year}$1${month}$2`);
  else return null;
  return url.href;
}

function datedLink(href, from, to) {
  const url = new URL(href);
  [...url.searchParams.keys()].filter(name => PAGE_PARAM.test(name)).forEach(name => url.searchParams.delete(name));
  const fields = [...url.searchParams].map(([name, value]) => ({ name, print: DATE_VALUES.find(format => format.test.test(value))?.print })).filter(field => field.print);
  if (fields.length && setDates(fields, from, to, (field, value) => url.searchParams.set(field.name, value))) return url.href;
  const path = url.pathname.match(/\/(20\d\d)([-/])(\d\d)\2(\d\d)\/?$/);
  if (!path) return monthLink(url, from, to);
  if (from !== to) return null;
  url.pathname = url.pathname.replace(/\/20\d\d[-/]\d\d[-/]\d\d(\/?)$/, `/${from.replace(/-/g, path[2])}$1`);
  return url.href;
}

function formInputs(node, found = [], depth = 0) {
  if (depth > MAX_DEPTH) return found;
  if (["input", "select"].includes(node.tagName)) found.push({ tag: node.tagName, ...attributesOf(node) });
  (node.childNodes || []).forEach(child => formInputs(child, found, depth + 1));
  return found;
}

function datedForm(page, from, to) {
  for (const { node, attrs } of page.forms) {
    if (/post/i.test(attrs.method || "")) continue;
    const target = absolute(/\/admin\//.test(attrs.action || "") ? page.url : attrs.action || page.url, page.url);
    if (!target || hostOf(target) !== hostOf(page.url)) continue;
    const inputs = formInputs(node).filter(input => input.name);
    const fields = inputs.map(input => {
      const known = FORMATS.find(([test]) => test.test(input.placeholder || input["data-format"] || "")), shown = DATE_VALUES.find(format => format.test.test(input.value || ""));
      const print = input.type === "date" ? DATE_VALUES[0].print : DATE_NAME.test(input.name) || FROM_NAME.test(paramWords(input.name)) || TO_NAME.test(paramWords(input.name)) ? (known ? DATE_VALUES[known[1]].print : shown?.print) : null;
      return { name: input.name, print };
    }).filter(field => field.print);
    if (!fields.length) continue;
    const url = new URL(target);
    [...url.searchParams.keys()].filter(name => PAGE_PARAM.test(name)).forEach(name => url.searchParams.delete(name));
    inputs.filter(input => input.type === "hidden" && input.value && !/token|csrf|nonce/i.test(input.name)).forEach(input => url.searchParams.set(input.name, input.value));
    if (setDates(fields, from, to, (field, value) => url.searchParams.set(field.name, value))) return url.href;
  }
  return null;
}

// The same calendar for the wanted days, only when the page or its interface shows how.
function datedUrl({ url, body, from, to }) {
  const base = absolute(url, url), text = String(body || "");
  if (!base) return null;
  const page = /^\s*[{[]/.test(text) ? null : { ...readTree(text), url: base };
  const tribe = /\/wp-json\/tribe\/events\/v1\/events/.test(base) ? base : page && tribeInterface(page);
  if (tribe) {
    const target = new URL(tribe);
    target.search = "";
    target.searchParams.set("start_date", `${from} 00:00:00`);
    target.searchParams.set("end_date", `${to} 23:59:59`);
    target.searchParams.set("per_page", "50");
    return target.href;
  }
  const own = datedLink(base, from, to);
  if (own || !page) return own;
  const here = pathOf(base).replace(/\/$/, "");
  for (const link of page.links) {
    const href = absolute(link.attrs.href, base);
    if (!href || hostOf(href) !== hostOf(base) || /\.ics|ical/i.test(href)) continue;
    // Only day links of this very calendar; ?date= on another page is one event's session.
    const path = pathOf(href).replace(/\/20\d\d[-/]\d\d(?:[-/]\d\d)?\/?$/, "").replace(/\/$/, "");
    const dated = path === here ? datedLink(href, from, to) : null;
    if (dated) return dated;
  }
  return datedForm(page, from, to);
}

// ---- Entry --------------------------------------------------------------

function emptyPage(url) {
  return { url, language: null, title: "", links: [], elements: [], runs: [], scripts: [], heads: [], forms: [], data: [] };
}

/**
 * A small organizer may publish one genuine event on its own page, without
 * structured data or repeated calendar cards. A single event heading and
 * explicit, unique date, time and venue fields are independent witnesses.
 * A booking period, a general offer or a date with no place is insufficient.
 */
function readExplicitEventPage(page, context) {
  const headings = page.elements.filter(element => element.tag === "h1" && !element.skipped && element.to > element.from);
  if (headings.length !== 1) return [];
  const [heading] = headings;
  const title = elementText(page, heading);
  if (!isTitle(title) || !isUsable({ title }) || categoryOf({ title }) === "other") return [];
  const top = ancestorsOf(heading).find(element => ["main", "article", "body"].includes(element.tag));
  const blocks = blocksOf(page, heading.to, Math.min(top?.to ?? page.runs.length, heading.to + 260), top).slice(0, 100);
  const label = /^(date|event date|time|event time|location|venue|where|price|วันที่|เวลา|สถานที่)\s*[:：]\s*(.*)$/iu;
  const fields = new Map();
  for (const [index, block] of blocks.entries()) {
    const match = block.text.match(label);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const kind = /^(?:date|event date|วันที่)$/u.test(key) ? "date"
      : /^(?:time|event time|เวลา)$/u.test(key) ? "time"
      : key === "price" ? "price" : "venue";
    const value = match[2].trim() || blocks[index + 1]?.text;
    if (!value || value.length > 200 || label.test(value) || fields.has(kind)) return [];
    fields.set(kind, value);
  }
  const date = fields.get("date"), time = fields.get("time"), venue = fields.get("venue");
  if (!date || !time || !venue || /^(?:tbc|tba|to be (?:announced|confirmed|decided)|online|virtual)(?:\b|$)/i.test(venue)) return [];
  const when = readDateText(date + " " + time, context);
  if (!when?.starts_on || !when.time || when.weak || when.year_inferred) return [];
  const event = makeEvent({
    ...when, title, venue, url: page.url, price: fields.get("price"),
    cancelled: blocks.some(block => block.text.length < 60 && isCancelled(block.text)),
  }, page);
  return event ? [event] : [];
}

function readBody({ url, body, contentType, language, timezone, today }) {
  const text = String(body || ""), context = { language, timezone, today };
  if (/text\/calendar/i.test(contentType || "") || /^\s*BEGIN:VCALENDAR/i.test(text)) {
    const page = emptyPage(url);
    return { page, layers: { ical: readIcal(text, page, dateContext(context)) } };
  }
  if (/[/+]json/i.test(contentType || "") || /^\s*[{[]/.test(text)) {
    const page = emptyPage(url), data = parseJson(text), reading = dateContext(context);
    if (Array.isArray(data?.events) && data.events.some(event => event?.start_date && event.title !== undefined)) {
      const next = absolute(data.next_rest_url, url);
      return { page, layers: { events_calendar: readEventsCalendar(data, page, reading) }, next: next && hostOf(next) === hostOf(url) ? next : null };
    }
    const next = [data?.next, data?.links?.next, data?.meta?.next].map(value => absolute(typeof value === "string" ? value : value?.href, url)).find(value => value && hostOf(value) === hostOf(url));
    // Data served as an event interface needs no second event to be believed.
    return { page, layers: { embedded_json: data ? walkJson(data, page, reading, pathOf(url)) : [] }, next: next || null };
  }
  if (/^\s*(?:<\?xml[^>]*>\s*)?(?:<\?[^>]*>\s*|<!--(?:(?!-->)[\s\S])*-->\s*)*<(?:rss|feed|rdf:RDF)[\s>]/i.test(text)) {
    const page = emptyPage(url);
    return { page, layers: { cards: readFeed(text, page, dateContext({ ...context, text })) } };
  }
  const page = { ...readTree(text), url };
  const reading = dateContext({ ...context, pageLanguage: page.language, text: page.runs.slice(0, 20000).map(run => run.text).join(" ") });
  page.reading = reading;
  const own = { ...reading, heading: pageMonth(page, reading) };
  const layers = { json_ld: readJsonLd(page, own), embedded_json: readEmbedded(embeddedValues(page), page, own), cards: readCards(page, reading) };
  if (!Object.values(layers).some(events => events.length)) layers.cards = readExplicitEventPage(page, reading);
  return { page, layers, next: nextLink(page) };
}

// The words of a page as printed, its footer included: that is where a house says where it is.
const printedText = body => body.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");

function readPageEvents({ url, body, contentType = "", language = null, timezone = null, today, city = null }) {
  const base = absolute(url, url);
  if (!base) return { events: [], layer: null, next: null, calendars: [], feeds: [], elsewhere: null };
  const { page, layers, next = null } = readBody({ url: base, body, contentType, language, timezone, today });
  const events = withoutHeadings(withoutTranslations(joinOccurrences(mergeLayers(layers)), page)).map(event => upcoming(event, today)).filter(Boolean)
    .sort((a, b) => a.starts_on.localeCompare(b.starts_on) || (a.time || "").localeCompare(b.time || "") || a.title.localeCompare(b.title)).slice(0, MAX_EVENTS);
  const share = layer => events.filter(event => event.layer === layer).length;
  const layer = events.length ? LAYERS.reduce((best, name) => (share(name) > share(best) ? name : best)) : null;
  const elsewhere = city && /^\s*</.test(String(body)) ? siteElsewhere({ text: printedText(String(body)), html: String(body) }, city) : null;
  return { events: events.map(publicEvent), layer, next, calendars: calendarLinks(page), feeds: announcedFeeds(page), elsewhere };
}

module.exports = {
  isAboutTheHouse, isEventName,
  datedUrl, readPageEvents,
  // For own-page.js, which reads one event's page with the same eyes.
  pageParts: { ADDRESS_CLASS, HEADINGS, VENUE_CLASS, VENUE_LABEL, absolute, blocksOf, elementText, emptyPage, isCancelled, isDayText, postponement, readJsonLd, readTree, stampsIn },
};
