"use strict";

// Reads printed dates and clocks in many languages. The text is cut into tokens
// (day, month, weekday, year, clock, range sign) and a small grammar joins them.
// Whatever does not add up to a real calendar day is left out, never guessed.

// Twelve months per language, folded (no accents, lower case), forms split by space.
const MONTHS = {
  en: "january jan|february feb|march mar|april apr|may|june jun|july jul|august aug|september sept sep|october oct|november nov|december dec",
  sv: "januari jan|februari feb|mars mar|april apr|maj|juni jun|juli jul|augusti aug|september sept sep|oktober okt|november nov|december dec",
  de: "januar janner jaenner jan|februar feber feb|marz maerz mrz mar|april apr|mai|juni jun|juli jul|august aug|september sept sep|oktober okt|november nov|dezember dez",
  fr: "janvier janv jan|fevrier fevr fev|mars|avril avr|mai|juin|juillet juil|aout|septembre sept sep|octobre oct|novembre nov|decembre dec",
  es: "enero ene|febrero feb|marzo mar|abril abr|mayo may|junio jun|julio jul|agosto ago|septiembre setiembre sept sep set|octubre oct|noviembre nov|diciembre dic",
  ca: "gener gen|febrer febr feb|marc|abril abr|maig|juny|juliol jul|agost ag|setembre set|octubre oct|novembre nov|desembre des",
  pt: "janeiro jan|fevereiro fev|marco mar|abril abr|maio mai|junho jun|julho jul|agosto ago|setembro set|outubro out|novembro nov|dezembro dez",
  it: "gennaio gen|febbraio feb|marzo mar|aprile apr|maggio mag|giugno giu|luglio lug|agosto ago|settembre sett set|ottobre ott|novembre nov|dicembre dic",
  nl: "januari jan|februari feb|maart mrt|april apr|mei|juni jun|juli jul|augustus aug|september sept sep|oktober okt|november nov|december dec",
  da: "januar jan|februar feb|marts mar|april apr|maj|juni jun|juli jul|august aug|september sept sep|oktober okt|november nov|december dec",
  no: "januar jan|februar feb|mars mar|april apr|mai|juni jun|juli jul|august aug|september sept sep|oktober okt|november nov|desember des",
  fi: "tammikuuta tammikuu tammi|helmikuuta helmikuu helmi|maaliskuuta maaliskuu maalis|huhtikuuta huhtikuu huhti|toukokuuta toukokuu touko|kesakuuta kesakuu kesa|heinakuuta heinakuu heina|elokuuta elokuu elo|syyskuuta syyskuu syys|lokakuuta lokakuu loka|marraskuuta marraskuu marras|joulukuuta joulukuu joulu",
  sl: "januarja januar jan|februarja februar feb|marca marec mar|aprila april apr|maja maj|junija junij jun|julija julij jul|avgusta avgust avg|septembra september sept sep|oktobra oktober okt|novembra november nov|decembra december dec",
  hr: "sijecnja sijecanj sij|veljace veljaca velj|ozujka ozujak ozu|travnja travanj tra|svibnja svibanj svi|lipnja lipanj lip|srpnja srpanj srp|kolovoza kolovoz kol|rujna rujan ruj|listopada listopad lis|studenoga studenog studeni stu|prosinca prosinac pro",
  pl: "stycznia styczen sty|lutego luty lut|marca marzec mar|kwietnia kwiecien kwi|maja maj|czerwca czerwiec cze|lipca lipiec lip|sierpnia sierpien sie|wrzesnia wrzesien wrz|pazdziernika pazdziernik paz|listopada listopad lis|grudnia grudzien gru",
  cs: "ledna leden led|unora unor uno|brezna brezen bre|dubna duben dub|kvetna kveten kve|cervna cerven cvn|cervence cervenec cvc|srpna srpen srp|zari zar|rijna rijen rij|listopadu listopad lis|prosince prosinec pro",
  el: "ιανουαριου ιανουαριος ιαν|φεβρουαριου φεβρουαριος φεβ|μαρτιου μαρτιος μαρ|απριλιου απριλιος απρ|μαιου μαιος μαι|ιουνιου ιουνιος ιουν|ιουλιου ιουλιος ιουλ|αυγουστου αυγουστος αυγ|σεπτεμβριου σεπτεμβριος σεπτ σεπ|οκτωβριου οκτωβριος οκτ|νοεμβριου νοεμβριος νοεμ νοε|δεκεμβριου δεκεμβριος δεκ",
  tr: "ocak oca|subat sub|mart mar|nisan nis|mayis may|haziran haz|temmuz tem|agustos agu|eylul eyl|ekim eki|kasim kas|aralik ara",
  sk: "januara januar jan|februara februar feb|marca marec mar|aprila april apr|maja maj|juna jun|jula jul|augusta august aug|septembra september sep|oktobra oktober okt|novembra november nov|decembra december dec",
  ro: "ianuarie ian|februarie feb|martie mar|aprilie apr|mai|iunie iun|iulie iul|august aug|septembrie sept sep|octombrie oct|noiembrie nov|decembrie dec",
  hu: "januar jan|februar febr feb|marcius marc|aprilis apr|majus maj|junius jun|julius jul|augusztus aug|szeptember szept|oktober okt|november nov|december dec",
  et: "jaanuar jaan jaanuari jaanuaril jaanuarist jaanuarini|veebruar veebr veebruari veebruaril veebruarist veebruarini|marts martsi martsil martsist martsini|aprill apr aprilli aprillil aprillist aprillini|mai mail maist maini|juuni juunil juunist juunini|juuli juulil juulist juulini|august aug augusti augustil augustist augustini|september sept septembri septembril septembrist septembrini|oktoober okt oktoobri oktoobril oktoobrist oktoobrini|november nov novembri novembril novembrist novembrini|detsember dets detsembri detsembril detsembrist detsembrini",
  lv: "janvaris janvari janvara janvaram janvarim janv jan|februaris februari februara februaram februarim febr feb|marts marti marta martam martim mar|aprilis aprili aprila aprilam aprilim apr|maijs maiji maija maijam maijim|junijs juniji junija junijam junijim jun|julijs juliji julija julijam julijim jul|augusts augusti augusta augustam augustim aug|septembris septembri septembra septembram septembrim sept sep|oktobris oktobri oktobra oktobram oktobrim okt|novembris novembri novembra novembram novembrim nov|decembris decembri decembra decembram decembrim dec",
  lt: "sausio sausis saus|vasario vasaris vas|kovo kovas|balandzio balandis bal|geguzes geguze geg|birzelio birzelis birz|liepos liepa liep|rugpjucio rugpjutis rugp|rugsejo rugsejis rugs|spalio spalis spal|lapkricio lapkritis lapkr|gruodzio gruodis gruod",
  is: "januar jan|februar feb|mars mar|april apr|mai|juni jun|juli jul|agust agu|september sept sep|oktober okt|november nov|desember des",
  mt: "jannar jan|frar fra|marzu mar|april apr|mejju mej|gunju gun|lulju lul|awwissu aww|settembru sett set|ottubru ott|novembru nov|dicembru dic",
  id: "januari jan|februari feb|maret mar|april apr|mei|juni jun|juli jul|agustus agu agt|september sept sep|oktober okt|november nov|desember des",
  ms: "januari jan|februari feb|mac|april apr|mei|jun|julai jul|ogos ogo|september sept sep|oktober okt|november nov|disember dis",
  sr: "januara januar jan јануара јануар јан|februara februar feb фебруара фебруар феб|marta mart mar марта март мар|aprila april apr априла април апр|maja maj маја мај|juna juni jun јуна јуни јун|jula juli jul јула јули јул|avgusta avgust avg augusta august августа август авг|septembra septembar sept sep септембра септембар сеп|oktobra oktobar okt октобра октобар окт|novembra novembar nov новембра новембар нов|decembra decembar dec децембра децембар дец",
  mk: "јануари јан|февруари фев|март мар|април апр|мај|јуни јун|јули јул|август авг|септември сеп|октомври окт|ноември ное|декември дек",
  bg: "януари яну ян|февруари фев|март мар|април апр|маи|юни|юли|август авг|септември септ сеп|октомври окт|ноември ное|декември дек",
  ru: "января январь янв|февраля февраль февр фев|марта март мар|апреля апрель апр|мая маи|июня июнь июн|июля июль июл|августа август авг|сентября сентябрь сент сен|октября октябрь окт|ноября ноябрь нояб ноя|декабря декабрь дек",
  uk: "січня січень січ|лютого лютии лют|березня березень бер|квітня квітень квіт кві|травня травень трав тра|червня червень черв чер|липня липень лип|серпня серпень серп сер|вересня вересень вер|жовтня жовтень жовт жов|листопада листопад лист лис|грудня грудень груд гру",
};

// Monday first. Short forms count only next to a day number, so 'so' and 'do' are safe.
const WEEKDAYS = {
  en: "monday mon|tuesday tues tue|wednesday weds wed|thursday thurs thur thu|friday fri|saturday sat|sunday sun",
  sv: "mandag man|tisdag tis|onsdag ons|torsdag tors tor|fredag fre|lordag lor|sondag son",
  de: "montag mo|dienstag di|mittwoch mi|donnerstag do|freitag fr|samstag sonnabend sa|sonntag so",
  fr: "lundi lun|mardi mar|mercredi mer|jeudi jeu|vendredi ven|samedi sam|dimanche dim",
  es: "lunes lun lu|martes mar ma|miercoles mie mi|jueves jue ju|viernes vie vi|sabado sab sa|domingo dom do",
  ca: "dilluns dl|dimarts dt|dimecres dc|dijous dj|divendres dv|dissabte ds|diumenge dg",
  pt: "segunda seg|terca ter|quarta qua|quinta qui|sexta sex|sabado sab|domingo dom",
  it: "lunedi lun|martedi mar|mercoledi mer|giovedi gio|venerdi ven|sabato sab|domenica dom",
  nl: "maandag ma|dinsdag di|woensdag wo|donderdag do|vrijdag vr|zaterdag za|zondag zo",
  da: "mandag man ma|tirsdag tirs tir ti|onsdag ons|torsdag tors tor to|fredag fre fr|lordag lor lo|sondag son so",
  no: "mandag man ma|tirsdag tirs tir ti|onsdag ons|torsdag tors tor to|fredag fre fr|lordag lor lo|sondag son so",
  fi: "maanantaina maanantai ma|tiistaina tiistai ti|keskiviikkona keskiviikko ke|torstaina torstai to|perjantaina perjantai pe|lauantaina lauantai la|sunnuntaina sunnuntai su",
  sl: "ponedeljek pon|torek tor|sreda sredo sre|cetrtek cet|petek pet|sobota soboto sob|nedelja nedeljo ned",
  hr: "ponedjeljak pon|utorak uto|srijeda srijedu srijede sri|cetvrtak cet|petak pet|subota subotu subote sub|nedjelja nedjelju nedjelje ned",
  pl: "poniedzialek pon pn|wtorek wt|sroda srode sr|czwartek czw|piatek pt|sobota sobote sob sb|niedziela niedziele niedzieli niedz ndz nd",
  cs: "pondeli po|utery ut|streda stredu st|ctvrtek ct|patek pa|sobota sobotu so|nedele nedeli ne",
  el: "δευτερα δευ|τριτη τρι|τεταρτη τετ|πεμπτη πεμ|παρασκευη παρ|σαββατο σαβ|κυριακη κυρ",
  tr: "pazartesi pzt|sali sal|carsamba car|persembe per|cuma cum|cumartesi cmt|pazar paz",
  sk: "pondelok po|utorok ut|streda stredu|stvrtok|piatok pia pi|sobota sobotu|nedela nedelu ne",
  ro: "luni lun lu|marti mar ma|miercuri mie mi|joi jo|vineri vin vi|sambata sam sb|duminica dum du",
  hu: "hetfo hetfon|kedd kedden|szerda szerdan sze|csutortok csutortokon csut|pentek penteken pen|szombat szombaton szo|vasarnap vas",
  et: "esmaspaev esmaspaeval|teisipaev teisipaeval|kolmapaev kolmapaeval|neljapaev neljapaeval|reede reedel|laupaev laupaeval|puhapaev puhapaeval",
  lv: "pirmdiena pirmdien pirmdienu|otrdiena otrdien otrdienu|tresdiena tresdien tresdienu|ceturtdiena ceturtdien ceturtdienu|piektdiena piektdien piektdienu|sestdiena sestdien sestdienu|svetdiena svetdien svetdienu",
  lt: "pirmadienis pirmadieni|antradienis antradieni|treciadienis treciadieni|ketvirtadienis ketvirtadieni|penktadienis penktadieni|sestadienis sestadieni|sekmadienis sekmadieni",
  is: "manudagur manudag manudaginn man|þriðjudagur þriðjudag þriðjudaginn þri|miðvikudagur miðvikudag miðvikudaginn mið|fimmtudagur fimmtudag fimmtudaginn fim|fostudagur fostudag fostudaginn fos|laugardagur laugardag laugardaginn lau|sunnudagur sunnudag sunnudaginn sun",
  mt: "tnejn tne|tlieta tli|erbgħa erb|ħamis ħam|gimgħa gim|sibt sib|ħadd ħad",
  id: "senin sen|selasa sel|rabu rab|kamis kam|jumat jum|sabtu sab|minggu min",
  ms: "isnin isn|selasa sel|rabu rab|khamis kha|jumaat jum|sabtu sab|ahad",
  sr: "ponedeljak pon понедељак пон|utorak uto уторак уто|sreda sredu srede sre среда среду среде сре|cetvrtak cet четвртак чет|petak pet петак пет|subota subotu subote sub субота суботу суботе суб|nedelja nedelju nedelje ned недеља недељу недеље нед",
  mk: "понеделник пон|вторник вто|среда сре|четврток чет|петок пет|сабота саб|недела нед",
  bg: "понеделник пон пн|вторник вт|сряда ср|четвъртък чет чт|петък пет пт|събота съб сб|неделя нед нд",
  ru: "понедельник пн|вторник вт|среда среду ср|четверг чт|пятница пятницу пт|суббота субботу сб|воскресенье вс",
  uk: "понеділок пн|вівторок вт|середа середу ср|четвер чт|ятниця ятницю пт|субота суботу сб|неділя неділю нд",
};
// The forms that mean every week by themselves: "Fridays", "freitags".
const WEEKLY_FORMS = {
  en: "mondays|tuesdays|wednesdays|thursdays|fridays|saturdays|sundays",
  sv: "mandagar|tisdagar|onsdagar|torsdagar|fredagar|lordagar|sondagar",
  de: "montags montagen|dienstags dienstagen|mittwochs mittwochen|donnerstags donnerstagen|freitags freitagen|samstags samstagen sonnabends|sonntags sonntagen",
  fr: "lundis|mardis|mercredis|jeudis|vendredis|samedis|dimanches",
  es: "|||||sabados|domingos",
  ca: "|||||dissabtes|diumenges",
  pt: "segundas|tercas|quartas|quintas|sextas|sabados|domingos",
  it: "|||||sabati|domeniche",
  nl: "maandagen|dinsdagen|woensdagen|donderdagen|vrijdagen|zaterdagen|zondagen",
  da: "mandage|tirsdage|onsdage|torsdage|fredage|lordage|sondage",
  no: "mandager|tirsdager|onsdager|torsdager|fredager|lordager|sondager",
  fi: "maanantaisin|tiistaisin|keskiviikkoisin|torstaisin|perjantaisin|lauantaisin|sunnuntaisin",
  sl: "ponedeljkih ponedeljke|torkih torke|sredah srede|cetrtkih cetrtke|petkih petke|sobotah sobote|nedeljah nedelje",
  hr: "ponedjeljkom|utorkom|srijedom|cetvrtkom|petkom|subotom|nedjeljom",
  pl: "poniedzialki|wtorki|srody|czwartki|piatki|soboty|",
  cs: "pondelky||stredy|ctvrtky|patky|soboty|",
  el: "δευτερες|τριτες|τεταρτες|πεμπτες|παρασκευες|σαββατα|κυριακες",
  tr: "pazartesileri|salilari|carsambalari|persembeleri|cumalari|cumartesileri|pazarlari",
  hu: "hetfonkent|keddenkent|szerdankent|csutortokonkent|pentekenkent|szombatonkent|vasarnaponkent",
  et: "esmaspaeviti|teisipaeviti|kolmapaeviti|neljapaeviti|reedeti|laupaeviti|puhapaeviti",
  lv: "pirmdienas|otrdienas|tresdienas|ceturtdienas|piektdienas|sestdienas|svetdienas",
  lt: "pirmadieniais|antradieniais|treciadieniais|ketvirtadieniais|penktadieniais|sestadieniais|sekmadieniais",
  sk: "pondelky|utorky|stredy|stvrtky|piatky|soboty|",
  ro: "lunea|martea|miercurea|joia|vinerea||",
  is: "manudaga|þriðjudaga|miðvikudaga|fimmtudaga|fostudaga|laugardaga|sunnudaga",
  ru: "понедельникам|вторникам|средам|четвергам|пятницам|субботам|воскресеньям",
  uk: "щопонеділка|щовівторка|щосереди|щочетверга||щосуботи|щонеділі",
  sr: "ponedeljkom понедељком|utorkom уторком|sredom средом|cetvrtkom четвртком|petkom петком|subotom суботом|nedeljom недељом",
};
// Words that make the weekday after them weekly. Spanish says "los viernes".
const EVERY_WORDS = {
  en: "every each", sv: "varje varannan", de: "jeden jeder jede jedes", fr: "chaque", es: "cada los", ca: "cada els", pt: "cada toda todo", it: "ogni tutti tutte",
  nl: "elke iedere", da: "hver", no: "hver annenhver", fi: "joka", sl: "vsak vsako vsaki", hr: "svaki svaku svake", pl: "kazdy kazda co", cs: "kazdy kazdou kazde", el: "καθε", tr: "her",
  sk: "kazdy kazdu", ro: "fiecare", hu: "minden", et: "iga igal", lv: "katru", lt: "kiekviena", is: "hvern", id: "setiap", ms: "setiap", sr: "svaki svaku svake сваки сваку сваке",
  mk: "секој секоја", bg: "всеки всяка всяко", ru: "каждыи каждую каждое", uk: "кожного кожну",
};
// "Friday nights", "cuma günleri"
const WEEKLY_AFTER = new Set("nights evenings mornings afternoons gunleri aksamlari".split(" "));
// "Every other Friday" and "every first Friday" say a rhythm, but not which days.
const RHYTHM_WORDS = new Set(("other second third fourth first last alternate varannan annenhver andra annan tredje forsta sista zweiten zweite zweiter dritten dritte ersten erste erster letzten letzte premier premiere deuxieme troisieme dernier "
  + "primer primera primeros segundo tercer ultimo ultima primeiro primeira prima primo seconda secondo tweede eerste derde laatste anden annen forste sidste siste toinen ensimmainen viimeinen drugi drugo prvi prvo prvu zadnji zadnjo "
  + "druga pierwszy pierwsza ostatni ostatnia druhy druhou prvni posledni δευτερη πρωτη τελευταια ilk son").split(" "));
const OPEN_WORDS = new Set("open oppet geoffnet ouvert abierto obert aberto aperto geopend aben apent avoinna odprto otvoreno otwarte otevreno ανοιχτα acik".split(" "));
// What may stand around the weekdays without making them about something else.
const WEEKLY_NEAR = new Set(("all alla alle tous toutes todos todas tots totes vse sve wszystkie vsechny week vecka woche semaine semana setmana settimana always alltid jeweils immer "
  + "only nur bara endast seulement solo solamente alleen kun pa an nos nas aos as ai i の").split(" "));
const CJK_WEEKDAYS = "月火水木金土日";
const CJK_LANGUAGES = ["ja", "zh", "ko"];

// Words that stand between two dates and mean "to".
const RANGE_WORDS = {
  en: "to until till through thru", sv: "till tom", de: "bis", fr: "au jusqu'au", es: "al a hasta", ca: "al fins",
  pt: "a ao ate", it: "al a fino", nl: "tot t/m", da: "til", no: "til", sl: "do", hr: "do", pl: "do", cs: "do az", el: "εως μεχρι ως",
  sk: "do az", ro: "pana", et: "kuni", lv: "lidz", lt: "iki", is: "til", id: "hingga sampai", ms: "hingga", sr: "do до", mk: "до", bg: "до", ru: "до по", uk: "до по",
};
// The ones that also stand alone: "until 28 February".
const UNTIL_WORDS = new Set("until till through thru tom bis jusqu'au hasta fins ate fino tot til do εως μεχρι t/m pana kuni lidz iki hingga sampai до".split(" "));
const AND_WORDS = new Set("and och und et y e i en og ja in oraz και ve ou or".split(" "));
const FILLER_WORDS = new Set(("the of on at from de del den der dem des du von vom zum am um ab le la les el els los il lo o os dia di da das dal dall do "
  + "fran fr.o.m fom desde od ob u v ve w dne dnia th st nd rd om").split(" "));

// Short words that mean something else in the next country: they count only in their own language.
const OWN_AND = { ro: "si", hu: "es", lv: "un", lt: "ir", sr: "и", mk: "и", bg: "и", ru: "и", uk: "і та и", id: "dan", ms: "dan" };
const OWN_FILLERS = { ro: "din", lv: "no", lt: "nuo d", sr: "у од", mk: "од на во", bg: "от на в", ru: "с в на", uk: "з у в о на", is: "fra kl", id: "dari hari tanggal", ms: "dari hari pada", mt: "ta t minn" };
// Clock words and endings of one language, written as the reader knows them. A rewrite
// keeps its length, so that a place in the text stays the same place.
const OWN_WAYS = {
  ro: [[/(?<!\p{L})(?:orele|ora)(?=\s*\d)/gu, "kl"]],
  et: [[/(?<!\p{L})kell(?=\s*\d)/gu, "kl"], [/(?<=\p{L}i)st (?=\d)/gu, " - "]],
  lv: [[/(?<!\p{L})plkst(?=[.\s]*\d)/gu, "kl"]],
  is: [[/(?<!\p{L})klukkan(?=\s*\d)/gu, "kl"]],
  lt: [[/(?<=\d)\s?val(?!\p{L})/gu, " h"]],
  ru: [[/(?<=\d)\s?(?:часов|часа|ч)(?!\p{L})/gu, " h"]],
  bg: [[/(?<=\d)\s?(?:часа|ч)(?!\p{L})/gu, " h"]],
  hu: [[/(\d{1,2}) ora (\d\d) perc/gu, (_, hour, minute) => `${hour}:${minute}`], [/(?<=\d)\s?(?:orakor|oratol|ora)(?!\p{L})/gu, " h"], [/(?<=\d)-t[oe]l(?!\p{L})/gu, " - "], [/(?<=\d)-(?:ig|[aeo]n|jen|jan)(?!\p{L})/gu, ""]],
  mt: [[/(?<!\p{L})(?:i[ltsxdnrz])-(?=\p{L})/gu, ""], [/(?<!\p{L})ta?'/gu, ""]],
  cs: [[/(?<=\d\.?\s)a(?=\s\d)/gu, "&"]],
};
OWN_WAYS.sk = OWN_WAYS.cs;
OWN_WAYS.id = OWN_WAYS.ms = [[/(?<!\p{L})s\/?\.?d\.?(?=\s\d)/gu, "-"], [/(?<!\p{L})(?:pukul|jam)(?=\s*\d{1,2}(?:[.:]\d\d)?\s*(?:malam|mlm|petang|sore|pagi))/gu, ""],
  [/(?<!\p{L})(?:pukul|jam)(?=\s*\d)/gu, "kl"], [/(?<=\d\s*)(?:malam|mlm|petang|sore)(?!\p{L})/gu, "pm"], [/(?<=\d\s*)pagi(?!\p{L})/gu, "am"]];
// Thai programmes commonly print the Buddhist Era, which is 543 years
// ahead of the Gregorian calendar. Convert only a year declared as such
// or attached to a month/date. Never turn a four-digit price into a date.
const THAI_MONTHS = [
  ["มกราคม", "ม\\.ค\\.?"], ["กุมภาพันธ์", "ก\\.พ\\.?"], ["มีนาคม", "มี\\.ค\\.?"],
  ["เมษายน", "เม\\.ย\\.?"], ["พฤษภาคม", "พ\\.ค\\.?"], ["มิถุนายน", "มิ\\.ย\\.?"],
  ["กรกฎาคม", "ก\\.ค\\.?"], ["สิงหาคม", "ส\\.ค\\.?"], ["กันยายน", "ก\\.ย\\.?"],
  ["ตุลาคม", "ต\\.ค\\.?"], ["พฤศจิกายน", "พ\\.ย\\.?"], ["ธันวาคม", "ธ\\.ค\\.?"],
];
const EN_MONTHS = MONTHS.en.split("|").map(group => group.split(" ").at(-1).slice(0, 3));
const THAI_WEEKDAYS = ["จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์", "อาทิตย์"];
const thaiYear = year => Number(year) >= 2443 && Number(year) <= 2642 ? String(Number(year) - 543) : year;
OWN_WAYS.th = [
  [/[๐-๙]/gu, digit => String(digit.charCodeAt(0) - 0x0e50)],
  ...THAI_MONTHS.map((forms, index) => [new RegExp(forms.join("|"), "gu"), EN_MONTHS[index]]),
  ...THAI_WEEKDAYS.map((day, index) => [new RegExp("(?:วัน)?" + day + "(?:ที่)?", "gu"), ["mon", "tue", "wed", "thu", "fri", "sat", "sun"][index]]),
  [/วันที่(?=\s*\d)/gu, ""],
  [/พ\s*\.?\s*ศ\s*\.?\s*(2[456]\d{2})(?!\d)/gu, (_, year) => thaiYear(year)],
  [/(\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\s+)(2[456]\d{2})(?!\d)/g, (_, prefix, year) => prefix + thaiYear(year)],
  [/(\d{1,2}[./-]\d{1,2}[./-])(2[456]\d{2})(?!\d)/g, (_, prefix, year) => prefix + thaiYear(year)],
  [/เวลา(?=\s*\d)/gu, "kl"],
];
function inOwnWays(text, languages) {
  for (const language of languages) for (const [way, known] of OWN_WAYS[language] || []) text = text.replace(way, (...said) => { const form = typeof known === "string" ? known : known(...said); return (form.length > said[0].length ? form.trim() : form).padEnd(said[0].length); });
  return text;
}

const LANGUAGE_ALIASES = { nb: "no", nn: "no", bs: "sr", gl: "es" };
// Serbian and Bosnian pages also write as Croatian ones do.
const ALSO_READ = { sr: ["hr"] };
const DAY_MS = 86400000;
// A yearless date this recently gone is an event that just ended, not next year's.
const RECENT_DAYS = 150;
const MAX_CHAIN = 130;

const pad = value => String(value).padStart(2, "0");
const addDays = (day, count) => new Date(Date.parse(`${day}T00:00:00Z`) + count * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
const weekdayOf = day => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;

function dayOf(year, month, day) {
  const value = `${year}-${pad(month)}-${pad(day)}`;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? value : null;
}

const LETTERS = { "ł": "l", "ø": "o", "đ": "d", "ı": "i", "–": "-", "—": "-", "−": "-", "‐": "-", "‑": "-", "→": "-", "〜": "~", "’": "'", "\u00a0": " ", "\u2009": " ", "\u202f": " ", "\u3000": " " };
// Folds letter by letter, so a position in the folded text is the same in the printed one.
const foldedLetters = new Map();
function foldLetter(letter) {
  if (!foldedLetters.has(letter)) {
    const plain = LETTERS[letter.toLowerCase()] || letter.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
    foldedLetters.set(letter, plain.length === letter.length ? plain : letter);
  }
  return foldedLetters.get(letter);
}
const fold = text => String(text || "").normalize("NFC").toLowerCase().replace(/[^\u0000-\u007f]/gu, foldLetter);

function languageKey(value) {
  const base = String(value || "").toLowerCase().split(/[-_]/)[0];
  return LANGUAGE_ALIASES[base] || base;
}

const vocabularies = new Map();
function vocabulary(languages) {
  const key = languages.join(",");
  if (vocabularies.has(key)) return vocabularies.get(key);
  const months = new Map(), weekdays = new Map(), weekly = new Map(), every = new Set(), and = new Set(), fillers = new Set(), ranges = new Set(["から"]);
  const add = (forms, target) => (forms || "").split("|").forEach((group, index) =>
    group.split(" ").filter(Boolean).forEach(form => { if (!target.has(form)) target.set(form, index); }));
  for (const language of languages) {
    add(MONTHS[language], months);
    add(WEEKDAYS[language], weekdays);
    add(WEEKLY_FORMS[language], weekly);
    (EVERY_WORDS[language] || "").split(" ").filter(Boolean).forEach(word => every.add(word));
    (OWN_AND[language] || "").split(" ").forEach(word => and.add(word));
    (OWN_FILLERS[language] || "").split(" ").forEach(word => fillers.add(word));
    (RANGE_WORDS[language] || "").split(" ").filter(Boolean).forEach(word => ranges.add(word));
  }
  const words = { months, weekdays, weekly, every, and, fillers, ranges };
  vocabularies.set(key, words);
  return words;
}

// The language whose month and weekday names the text prints; null when it shows too few.
function guessLanguage(text, named) {
  const words = new Set(fold(String(text || "").slice(0, 200000)).match(/\p{L}{4,}/gu) || []);
  const hitsOf = language => `${MONTHS[language]}|${WEEKDAYS[language]}`.split(/[ |]/).filter(form => form.length > 3 && words.has(form)).length;
  // Neighbours share most month names, so one name more ("Maja") does not outweigh what the page says it is.
  let best = null, bestHits = Math.max(2, ...named.filter(language => MONTHS[language]).map(language => hitsOf(language) + 1));
  for (const language of Object.keys(MONTHS)) {
    const hits = hitsOf(language);
    if (hits > bestHits) { best = language; bestHits = hits; }
  }
  return best;
}

const US_ZONES = /^(?:America\/(?:New_York|Chicago|Denver|Los_Angeles|Phoenix|Detroit|Anchorage|Boise|Indiana\/|Kentucky\/)|Pacific\/Honolulu)/;
// 1/15 or 15/1. English pages differ, so a number over 12 or the region has to tell.
function monthComesFirst({ language, tags, text, timezone }) {
  if (CJK_LANGUAGES.includes(language)) return true;
  if (language !== "en") return false;
  let dayFirst = 0, monthFirst = 0;
  for (const match of String(text || "").matchAll(/(?<![\d/.])(\d{1,2})\/(\d{1,2})\/(?:20)?\d{2}(?!\d)/g)) {
    if (+match[1] > 12 && +match[2] <= 12) dayFirst += 1;
    if (+match[2] > 12 && +match[1] <= 12) monthFirst += 1;
  }
  if (dayFirst !== monthFirst) return monthFirst > dayFirst;
  const region = tags.map(tag => String(tag || "").match(/^en[-_]([a-z]{2})\b/i)?.[1]?.toUpperCase()).find(Boolean);
  return region ? ["US", "PH"].includes(region) : US_ZONES.test(timezone || "");
}

// What the reader must know about the page: its languages, its zone and today's date.
function dateContext({ language = null, pageLanguage = null, timezone = null, today, text = "" }) {
  const named = [pageLanguage, language].map(languageKey).filter(Boolean);
  if (/[\u0e00-\u0e7f]{2}/u.test(String(text).slice(0, 200000)) && !named.includes("th")) named.push("th");
  const guessed = CJK_LANGUAGES.includes(named[0]) ? null : guessLanguage(text, named.slice(0, 1));
  // The month names on the page outrank a wrong lang attribute.
  const languages = [...new Set([guessed, ...named, "en"].filter(Boolean).flatMap(name => [name, ...(ALSO_READ[name] || [])]))];
  return { languages, timezone, today, heading: null,
    monthFirst: monthComesFirst({ language: languages[0], tags: [pageLanguage, language], text, timezone }) };
}

// ---- Clocks -------------------------------------------------------------

const HM = "(\\d{1,2})(?:[:.](\\d{2}))?";
const TO = "\\s*(?:-|~|to|until|till|bis|a|as|ate|al|alle|do|til|tot)\\s*";
const HALF = "([ap])\\.?\\s?m\\b\\.?";
const NOT_PRICE = "(?!\\s*(?:€|£|\\$|kr\\b|eur\\b|euro|sek\\b|nok\\b|dkk\\b|chf\\b|zl\\b|kc\\b|%|km\\b|m\\b))";
const CLOCKS = [
  // 7:30 pm, 10 am - 5 pm
  { kind: "half", re: new RegExp(`${HM}\\s*${HALF}(?:${TO}${HM}\\s*${HALF})?`, "y") },
  // 7-9 pm
  { kind: "shared_half", re: new RegExp(`${HM}\\s*-\\s*${HM}\\s*${HALF}`, "y") },
  // 午後7時30分, 19時半, PM7:30
  { kind: "cjk", re: new RegExp(`(午前|午後|[ap]m)?\\s*(\\d{1,2})(?:時(?!間)(?:\\s*(\\d{1,2})分|(半))?|:(\\d{2}))(?:${TO}(午前|午後|[ap]m)?\\s*(\\d{1,2})(?:時(?:\\s*(\\d{1,2})分|(半))?|:(\\d{2})))?`, "y") },
  // kl. 19, klo 18.30-20, ore 21, godz. 19
  { kind: "plain", re: new RegExp(`(?:klockan|klokken|klo|kl|ore|godz|godzina|saat|hora)(?![a-z])\\.?:?\\s*${HM}(?!\\d)(?:${TO}(?:kl\\.?\\s*)?${HM}(?![\\d.]))?`, "y") },
  // 20 Uhr, 20-22 Uhr, 20.00 uur, 19. uri
  { kind: "plain", re: new RegExp(`${HM}\\.?(?:\\s*(?:uhr|uur))?(?:${TO}${HM})?\\s*(?:uhr|uur|uri)\\b`, "y") },
  { kind: "hours", re: new RegExp(`${HM}(?:${TO}${HM})?\\s*(?:hod|sati|hrs|heures|horas)\\b\\.?`, "y") },
  // 19h30, 19 h, 19h-21h
  { kind: "hours", re: /(\d{1,2})\s?h\s?(\d{2})?(?![\p{L}\d])(?:\s*(?:-|a|as|ate)\s*(\d{1,2})\s?h\s?(\d{2})?(?![\p{L}\d]))?/uy },
  // 19:30-21:00
  { kind: "plain", re: new RegExp(`(\\d{1,2}):(\\d{2})(?::\\d{2})?(?!\\d)(?:${TO}(\\d{1,2})[:.](\\d{2})(?!\\d))?`, "y") },
  // 19.30, only when it cannot be a day and month, and is not a price
  { kind: "dot", re: new RegExp(`(\\d{1,2})\\.(00|1[3-9]|[2-5]\\d)(?![\\d.])(?:\\s*-\\s*(\\d{1,2})(?:\\.(\\d{2}))?(?![\\d.]))?${NOT_PRICE}`, "y") },
];
const DOORS = /(?:doors?(?: open)?|einlass|inslapp|dorr(?:arna)?(?: oppnar)?|dorene|dore|puertas|portes?|porte|portas|ovet|vrata|zaal open|開場|otwarcie drzwi)(?: at| from)?[\s:.(|]*$/;
// "Register at the bar before 13:45" and "Bar open 9 am to 4 am" tell no beginning.
const DEADLINE = /(?<!\p{L})(?:regist(?:er|ration)|sign(?:ing)?[- ]?up|book(?:ing)?|rsvp|check[- ]?in|entry|entries|anmal(?:an|ning)?|anmeldung|inscriptions?|inscripcion(?:es)?)(?: \p{L}+){0,3} (?:by|before|closes?(?: at)?|senast(?: kl\.?)?|bis|avant|antes de)[\s:.(|]*$/u;
const HOUSE_OPEN = /(?<!\p{L})(?:bar|pub|club|restaurant|kitchen|cafe|shop|store|gym|reception|venue)(?: is)? opens?(?: daily)?(?: from)?[\s:.(|]*$/u;
const LENGTH = /(?:duree|duration|duracion|duracao|durata|dauer|speltid|langd|varighet|running time)[\s:.(|]*$/;

function clockValue(hour, minute, half) {
  let value = Number(hour);
  const minutes = Number(minute || 0);
  if (half === "p" && value < 12) value += 12;
  if (half === "a" && value === 12) value = 0;
  if (value === 24 && minutes === 0) value = 0;
  return value <= 23 && minutes <= 59 ? `${pad(value)}:${pad(minutes)}` : null;
}

const halfOf = word => (word === "午後" || word === "pm" ? "p" : word === "午前" || word === "am" ? "a" : null);

function clockFrom(kind, m) {
  if (kind === "half") return [clockValue(m[1], m[2], m[3]), m[4] ? clockValue(m[4], m[5], m[6]) : null];
  if (kind === "shared_half") {
    // "7-9 pm" shares the half; "11-2 pm" starts before noon.
    const same = Number(m[1]) % 12 <= Number(m[3]) % 12;
    return [clockValue(m[1], m[2], same ? m[5] : m[5] === "p" ? "a" : "p"), clockValue(m[3], m[4], m[5])];
  }
  if (kind === "cjk") {
    return [clockValue(m[2], m[4] ? 30 : m[3] || m[5], halfOf(m[1])),
      m[7] ? clockValue(m[7], m[9] ? 30 : m[8] || m[10], halfOf(m[6]) || halfOf(m[1])) : null];
  }
  // "1h30" and "2 horas" are lengths, and "3.50" is a price or a distance.
  if (kind !== "plain" && Number(m[1]) < 7) return [null, null];
  return [clockValue(m[1], m[2]), m[3] ? clockValue(m[3], m[4]) : null];
}

function clockAt(text, at) {
  const before = text.slice(Math.max(0, at - 24), at);
  if (/\d/.test(text[at]) ? /\d[.:]?$/.test(before) : /\p{L}$/u.test(before)) return null;
  for (const { kind, re } of CLOCKS) {
    re.lastIndex = at;
    const match = re.exec(text);
    const [time, end] = match ? clockFrom(kind, match) : [];
    if (!time || kind === "dot" && /(?:€|£|\$|kr|eur|sek)\s*$/.test(before) || kind === "hours" && LENGTH.test(before)) continue;
    return { type: "clock", time, endTime: end, doors: DOORS.test(before) || DEADLINE.test(text.slice(Math.max(0, at - 60), at)) || Boolean(end) && HOUSE_OPEN.test(text.slice(Math.max(0, at - 60), at)), length: match[0].trimEnd().length };
  }
  return null;
}

// ---- Tokens -------------------------------------------------------------

const isDayMonth = (day, month) => day >= 1 && day <= 31 && month >= 1 && month <= 12;

function numericDate(first, second, year, { dotted, strong }, context) {
  const monthFirst = dotted ? CJK_LANGUAGES.includes(context.languages[0]) : context.monthFirst;
  let day = monthFirst ? second : first, month = monthFirst ? first : second;
  if (!isDayMonth(day, month) && year && isDayMonth(month, day)) [day, month] = [month, day];
  if (!isDayMonth(day, month)) return null;
  // On an English page a printed weekday may show that the numbers stand the other way.
  return { type: "date", day, month, year, weak: !strong, swappable: !dotted && context.languages[0] === "en" && day <= 12 };
}

function numberToken(text, at, context) {
  const rest = text.slice(at, at + 40);
  const inNumber = /\d[.:]$/.test(text.slice(Math.max(0, at - 2), at));
  // The hour in "2027-01-01 17:00" is printed for people; one with a zone, or midnight sharp, is a machine's.
  let m = rest.match(/^(20\d\d)-(\d\d)-(\d\d)(?!\d)(?:t\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:z|[+-]\d\d:?\d\d)?| \d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:z|[+-]\d\d:?\d\d)| 00:00(?::00)?(?!\d))?/)
    || rest.match(/^(20\d\d)\s?[./]\s?(\d{1,2})\s?[./]\s?(\d{1,2})(?!\d)/);
  if (m && isDayMonth(+m[3], +m[2])) return { type: "date", day: +m[3], month: +m[2], year: +m[1], length: m[0].length };
  // 2026. gada, 2026 г., and in Lithuanian 2026 m.
  m = rest.match(/^(20\d\d)(?:\s*[年년]|\s?[гр]\.|\.?\s?gada(?!\p{L}))/u) || context.languages.includes("lt") && rest.match(/^(20\d\d)\s?m\./);
  if (m) return { type: "year", year: +m[1], leads: m[0].endsWith("gada"), length: m[0].length };
  m = rest.match(/^(\d{1,2})\s*[月월]\s*(\d{1,2})(?:\s*[日일号](?![間目])|(?=\s*[(・,~-]))/);
  if (m && isDayMonth(+m[2], +m[1])) return { type: "date", day: +m[2], month: +m[1], year: null, monthLed: true, length: m[0].length };
  m = rest.match(/^(\d{1,2})\s*[月월](?!間)/);
  if (m && +m[1] >= 1 && +m[1] <= 12) return { type: "month", month: +m[1] - 1, length: m[0].length };
  m = rest.match(/^(\d{1,2})\s*[日일](?![間目])/);
  if (m) return { type: "day", day: +m[1], length: m[0].length };
  // 15.01.2027, 15. 1. 2027, 15/01/2027, 15-01-2027, 15.01.27 (but not "15.1. 20 Uhr")
  m = rest.match(/^(\d{1,2})(\s?[./]\s?)(\d{1,2})\s?[./]\s?(20\d\d)(?!\d)/) || rest.match(/^(\d{1,2})(-)(\d{1,2})-(20\d\d)(?!\d)/)
    || context.languages.includes("th") && rest.match(/^(\d{1,2})([./-])(\d{1,2})[./-](19\d\d)(?!\d)/)
    || rest.match(/^(\d{1,2})([./])(\d{1,2})[./]([2-3]\d)(?![\d:.]|\s?(?:uhr|h\b))/);
  if (m) {
    const token = numericDate(+m[1], +m[3], m[4].length === 4 ? +m[4] : +m[4] + 2000, { dotted: m[2].includes("."), strong: true }, context);
    if (token) return { ...token, length: m[0].length };
  }
  m = rest.match(/^(\d{1,2})\s?\.\s?(\d{1,2})\.(?!\d)/);
  const dotted = m && !inNumber && numericDate(+m[1], +m[2], null, { dotted: true, strong: true }, context);
  if (dotted) return { ...dotted, length: m[0].length };
  // 15/1 may also be a fraction or a page count, and 15.1 a number: weak on their own.
  m = rest.match(/^(\d{1,2})([./])(\d{1,2})(?![\d./%])/);
  const weak = m && !inNumber && m[0] !== "24/7" && numericDate(+m[1], +m[3], null, { dotted: m[2] === ".", strong: false }, context);
  if (weak) return { ...weak, length: m[0].length };
  // "12+" is an age.
  m = rest.match(/^\d{1,2}\+(?!\d)/);
  if (m) return { type: "word", length: m[0].length };
  m = rest.match(/^(20\d\d)(?!\d)/) || context.languages.includes("th") && rest.match(/^(19\d\d)(?!\d)/);
  if (m) return { type: "year", year: +m[1], length: 4 };
  m = rest.match(/^(\d{1,2})(?!\d)(?:(?:\s?(?:st|nd|rd|th|er|re|eme)|[eoa°])(?![\p{L}\d]))?/u);
  if (m && !inNumber && +m[1] >= 1 && +m[1] <= 31) return { type: "day", day: +m[1], length: m[0].length };
  return { type: "word", length: rest.match(/^\d+/)[0].length };
}

const PHRASES = /^(?:t\.?\s?o\.?\s?m\b\.?|till och med\b|tot en met\b|t\/m|jusqu'au|(?:segundas?|tercas?|quartas?|quintas?|sextas?)-feiras?|fr\.o\.m\.?|\p{L}+)/u;

function wordToken(text, at, words) {
  const cjk = text.slice(at, at + 6).match(/^(?:\(\s?([月火水木金土日])(?:曜日?)?[\s・,)]|([月火水木金土日])曜日?)/);
  if (cjk) return { type: "weekday", trailing: true, weekday: CJK_WEEKDAYS.indexOf(cjk[1] || cjk[2]), length: cjk[0].length };
  const cjkWeekly = text[at] === "毎" && text.slice(at, at + 40).match(/^毎週\s*(?:[月火水木金土日](?:曜日?)?[・、,\s]*)+/)?.[0].trimEnd();
  if (cjkWeekly) return { type: "word", held: [...cjkWeekly.replace(/曜日?/g, "")].map(sign => CJK_WEEKDAYS.indexOf(sign)).filter(day => day >= 0), length: cjkWeekly.length };
  const printed = text.slice(at, at + 40).match(PHRASES)?.[0].split(/(?<=.)毎週/, 1)[0];
  if (!printed) return null;
  const upTo = /^(?:t\.\s?o\.\s?m|till och med)/.test(printed);
  const word = upTo ? "tom" : printed === "tot en met" ? "tot" : printed.replace(/-feiras?$/, "");
  const month = words.months.get(word), weekday = words.weekdays.get(word);
  // Spanish 'mar' is both Tuesday and March; its neighbours decide.
  const type = month !== undefined && weekday !== undefined ? "either" : month !== undefined ? "month" : weekday !== undefined ? "weekday" : "word";
  return { type, word, month, weekday, range: upTo || words.ranges.has(word), and: AND_WORDS.has(word) || words.and.has(word), filler: FILLER_WORDS.has(word) || words.fillers.has(word),
    every: words.every.has(word), weekly: words.weekly.get(word), length: printed.length };
}

function signToken(text, at) {
  const sign = text[at];
  if (sign === "-" || sign === "~") return { type: "dash", length: text[at + 1] === ">" ? 2 : 1 };
  const type = /[,&+/|·・、;•]/.test(sign) ? "comma" : /[.:@]/.test(sign) ? "dot" : "other";
  return { type, length: 1 };
}

const isSpace = letter => /[\s()[\]"「」【】]/.test(letter);
function tokenize(folded, context) {
  const text = inOwnWays(folded, context.languages);
  const words = vocabulary(context.languages), tokens = [];
  for (let at = 0; at < text.length;) {
    const letter = text[at];
    let token = null;
    if (/\d/.test(letter)) token = clockAt(text, at) || numberToken(text, at, context);
    else if (letter === "'" && /^'[23]\d(?!\d)/.test(text.slice(at, at + 4))) token = { type: "year", year: 2000 + Number(text.slice(at + 1, at + 3)), length: 3 };
    else if (/[\p{L}(]/u.test(letter)) token = /[午apkogsh]/.test(letter) && clockAt(text, at) || wordToken(text, at, words);
    if (!token && isSpace(letter)) { at += 1; continue; }
    token ||= signToken(text, at);
    tokens.push({ ...token, at, end: at + token.length });
    at += token.length;
  }
  markWeekly(tokens, text);
  return tokens;
}

// ---- Grammar ------------------------------------------------------------

const isMonth = token => token?.type === "month" || token?.type === "either";
const isWeekday = token => token?.type === "weekday" || token?.type === "either";
const isRange = token => token?.type === "dash" || Boolean(token?.range);
const isAnd = token => token?.type === "comma" || Boolean(token?.and);
const isFiller = token => token?.type === "dot" || token?.type === "word" && token.filler && !token.range;
const isGap = token => isFiller(token) || token?.type === "comma";

function skip(tokens, index, test = isFiller) {
  while (test(tokens[index])) index += 1;
  return index;
}

// The index after a weekday that stands before a date; the same index when none does.
function leadingWeekday(tokens, start) {
  if (!isWeekday(tokens[start])) return start;
  const next = skip(tokens, start + 1, isGap), token = tokens[next];
  const dayWithMonth = token?.type === "day" && isMonth(tokens[skip(tokens, next + 1)]);
  // "mar 12" alone is 12 March, "mar 12 ene" is a Tuesday.
  if (tokens[start].type === "either") return token?.type === "date" || dayWithMonth ? next : start;
  return ["day", "date"].includes(token?.type) || isMonth(token) && tokens[skip(tokens, next + 1)]?.type === "day" ? next : start;
}

// "Every Friday and Saturday", "fredagar": the days a season is held on. They no
// longer count as the weekday of the date printed after them.
function markWeekly(tokens, text) {
  const dayAt = token => token?.weekly ?? (token?.type === "weekday" ? token.weekday : undefined);
  if (!tokens.some(token => isWeekday(token) || token.weekly !== undefined || token.held)) return;
  // "Tue–Sun, 5 Oct – 10 Jan": neither weekday belongs to the date beside it.
  tokens.forEach((token, at) => {
    const next = tokens[at + 2];
    if (token.type !== "weekday" || next?.type !== "weekday" || !isRange(tokens[at + 1])) return;
    // But in "15 jan fri – sun 17 jan" both do.
    const after = skip(tokens, at + 3, isGap), isDated = tokens[after]?.type === "date" || tokens[after]?.type === "day" && isMonth(tokens[skip(tokens, after + 1)]);
    if (["day", "date", "month", "either", "year"].includes(tokens[at - 1]?.type) && isDated) return;
    if (WEEKLY_AFTER.has(tokens[at + 3]?.word) || tokens.slice(Math.max(0, at - 3), at).some(value => value.every)) return;
    Object.assign(token, { type: "word", hours: true });
    Object.assign(next, { type: "word", hours: true });
  });
  const isBetween = token => isFiller(token) || token?.type === "day" || Boolean(token?.and) || RHYTHM_WORDS.has(token?.word);
  for (let at = 0; at < tokens.length; at += 1) {
    const token = tokens[at];
    // Polish and Czech "od soboty" is from one Saturday.
    if (token.group || token.weekly !== undefined && /^(?:od|do)$/.test(tokens[at - 1]?.word || "")) continue;
    let first = at, last = at;
    if (isWeekday(token)) {
      do first -= 1; while (at - first < 4 && !tokens[first]?.every && isBetween(tokens[first]));
      if (!tokens[first]?.every) first = WEEKLY_AFTER.has(tokens[at + 1]?.word) ? at : -1;
    } else if (token.weekly === undefined && !token.held) continue;
    if (first < 0) continue;
    const days = new Set(token.held || [token.weekly ?? token.weekday]), members = [token];
    const rhythm = tokens.slice(first, at).some(value => value.type === "day" || RHYTHM_WORDS.has(value.word)) || RHYTHM_WORDS.has(tokens[first - 1]?.word);
    // "Friday and Saturday nights", "tis- och torsdagar"
    const partner = at - (tokens[at - 2]?.type === "dash" ? 3 : 2);
    if (first === at && isAnd(tokens[at - 1]) && tokens[partner]?.type === "weekday") { first = partner; days.add(tokens[first].weekday); members.push(tokens[first]); }
    for (;;) {
      const sign = tokens[last + 1], next = tokens[last + 2], day = dayAt(next);
      if (day === undefined || !isAnd(sign) && !isRange(sign)) break;
      // In "Fridays, Sat 19 December" the second weekday belongs to the date.
      if (!sign.and && !isRange(sign) && text[sign.at] !== "&" && next.weekly === undefined && leadingWeekday(tokens, last + 2) !== last + 2) break;
      if (isRange(sign) && !tokens[last].held) for (let between = tokens[last].weekly ?? tokens[last].weekday; between !== day; between = (between + 1) % 7) days.add(between);
      days.add(day);
      members.push(next);
      last += 2;
    }
    if (WEEKLY_AFTER.has(tokens[last + 1]?.word)) last += 1;
    const group = { days: [...days], rhythm, first, last, at: tokens[first].at, end: tokens[last].end };
    members.forEach(member => Object.assign(member, { type: "word", group }));
  }
}

function readCore(tokens, index, year) {
  const token = tokens[index];
  if (token?.type === "date") return { ...token, year: token.year || year, next: index + 1 };
  if (token?.type === "day") {
    let next = skip(tokens, index + 1), weekday = null;
    // "15 (fri) january"
    if (tokens[next]?.type === "weekday" && isMonth(tokens[skip(tokens, next + 1, isGap)])) {
      weekday = tokens[next].weekday;
      next = skip(tokens, next + 1, isGap);
    }
    if (isMonth(tokens[next])) return { day: token.day, month: tokens[next].month + 1, year, weekday, next: next + 1 };
    return { day: token.day, month: null, year: null, next: index + 1 };
  }
  if (!isMonth(token)) return null;
  const next = skip(tokens, index + 1);
  return tokens[next]?.type === "day" ? { day: tokens[next].day, month: token.month + 1, year, monthLed: true, next: next + 1 } : null;
}

// One printed day. Without a month it is partial and borrows one from its neighbour.
function readAtom(tokens, start) {
  let index = leadingWeekday(tokens, start);
  const lead = index > start ? tokens[start].weekday : null;
  let year = null;
  if (tokens[index]?.type === "year") {
    const next = skip(tokens, index + 1);
    // Latvian prints the year first and then day and month.
    const dayNext = tokens[index].leads && tokens[next]?.type === "day";
    if (!dayNext && !isMonth(tokens[next]) && !(tokens[next]?.type === "date" && !tokens[next].year)) return null;
    year = tokens[index].year;
    index = next;
  }
  const core = readCore(tokens, index, year);
  if (!core) return null;
  core.year ||= year;
  let { next } = core;
  let weekday = lead ?? core.weekday ?? null;
  if (!core.year && (core.month || isRange(tokens[start - 1]) || isAnd(tokens[start - 1]))) {
    const at = skip(tokens, next, isGap), after = tokens[at + 1];
    // In "1月15日 2027年2月" the year opens the next date.
    const opensNext = core.monthLed && (after?.type === "month" || after?.type === "date" && !after.year);
    if (tokens[at]?.type === "year" && !opensNext) { core.year = tokens[at].year; next = at + 1; }
  }
  const after = skip(tokens, next, isGap);
  if (weekday === null && tokens[after]?.type === "weekday") {
    const beyond = tokens[skip(tokens, after + 1, isGap)];
    // A weekday between two dates belongs to the later one, except in "1月15日(金)".
    if (tokens[after].trailing || !["day", "date", "month", "either"].includes(beyond?.type)) { weekday = tokens[after].weekday; next = after + 1; }
  }
  return { day: core.day, month: core.month, year: core.year || null, weekday, monthLed: core.monthLed, swappable: core.swappable,
    weak: Boolean(core.weak) && weekday === null, next, at: tokens[start].at, end: tokens[next - 1].end };
}

// What joins two days: a range sign (a clock may stand before it) or a comma or "and".
function readJoin(tokens, index) {
  let next = skip(tokens, index, isGap);
  next = tokens[next]?.type === "clock" ? skip(tokens, next + 1) : skip(tokens, index);
  if (isRange(tokens[next])) return { kind: "range", next: skip(tokens, next, token => isFiller(token) || isRange(token)) };
  next = skip(tokens, index);
  return isAnd(tokens[next]) ? { kind: "and", next: skip(tokens, next, token => isFiller(token) || isAnd(token)) } : null;
}

const ROOM = /^(?:studio|sal|room|hall|saal|salle|sala|stage|scen|scene|part|teil|vol|volume|no|nr|level|floor)$/;

function readChain(tokens, start) {
  const first = readAtom(tokens, start);
  if (!first) return null;
  const atoms = [first], joins = [];
  let next = first.next;
  while (atoms.length < MAX_CHAIN) {
    const join = readJoin(tokens, next), atom = join && readAtom(tokens, join.next), last = atoms.at(-1);
    if (!atom) break;
    // "January 15, 16" goes on, but "15 januari, 3" and "January 15, 3 bands" do not.
    if (atom.month === null && last.month !== null && !(last.monthLed && atom.day > last.day)) break;
    if (atom.month === null && last.monthLed) Object.assign(atom, { month: last.month, year: atom.year || null, monthLed: true });
    joins.push(join.kind);
    atoms.push(atom);
    next = atom.next;
  }
  // "Studio 2, 15 jan": the number belongs to the word before it.
  const before = tokens[start - 1];
  const comma = joins[0] === "and" && tokens[skip(tokens, first.next)]?.type === "comma";
  const stray = comma ? before?.type === "word" && !before.filler && !before.group : ROOM.test(before?.word || "");
  if (atoms.length > 1 && atoms[0].month === null && atoms[0].weekday === null && stray) { atoms.shift(); joins.shift(); }
  return { atoms, joins, next };
}

function shareMonthsAndYears(atoms) {
  for (let i = atoms.length - 2; i >= 0; i -= 1) atoms[i].month ??= atoms[i + 1].month;
  // "3 dec, 15 jan 2027": the year printed last counts backwards over New Year.
  for (let i = atoms.length - 2; i >= 0; i -= 1) {
    const { year, month } = atoms[i + 1];
    if (!atoms[i].year && year && atoms[i].month) atoms[i].year = atoms[i].month > month ? year - 1 : year;
  }
  for (let i = 1; i < atoms.length; i += 1) {
    const { year, month } = atoms[i - 1];
    if (!atoms[i].year && year && atoms[i].month) atoms[i].year = atoms[i].month < month ? year + 1 : year;
  }
}

function inferYear({ day, month, weekday }, context) {
  const thisYear = Number(context.today.slice(0, 4)), floor = addDays(context.today, -RECENT_DAYS);
  const year = context.heading?.year && context.heading.month === month ? context.heading.year
    : [thisYear - 1, thisYear, thisYear + 1, thisYear + 2].find(value => (dayOf(value, month, day) || "") >= floor);
  if (!year || weekday === null) return year || null;
  // A printed weekday settles the year; when no year fits, the date is not trustworthy.
  return [year, year - 1, year + 1].find(value => dayOf(value, month, day) && weekdayOf(dayOf(value, month, day)) === weekday) || null;
}

function resolveAtom(printed, context) {
  const atom = { ...printed };
  if (atom.month === null) {
    // "fre 15" under the heading "Januari 2027"
    if (!context.heading?.month || atom.weekday === null) return null;
    atom.month = context.heading.month;
  }
  const year = atom.year || inferYear(atom, context);
  let day = year && dayOf(year, atom.month, atom.day);
  if (day && atom.weekday !== null && weekdayOf(day) !== atom.weekday) {
    const swapped = atom.swappable && dayOf(year, atom.day, atom.month);
    day = swapped && weekdayOf(swapped) === atom.weekday ? swapped : null;
  }
  // The weekday or the month heading confirms a year that is not printed with the date.
  const sure = Boolean(atom.year || atom.weekday !== null || context.heading?.year && context.heading.month === atom.month);
  return day ? { day, inferred: !atom.year, sure } : null;
}

function resolveRange(first, last, context) {
  const end = resolveAtom(last, context);
  if (!end) return null;
  const endYear = Number(end.day.slice(0, 4));
  for (const year of first.year ? [first.year] : [endYear, endYear - 1]) {
    const start = resolveAtom({ ...first, year }, context);
    if (start && start.day <= end.day) return { start: start.day, end: end.day, inferred: end.inferred, sure: end.sure };
  }
  return null;
}

// "Biljetter till lör 23 januari" sells that evening; nothing runs until then.
const TICKETS_TO = /(?<!\p{L})(?:biljett(?:er)?|billett?(?:er)?|tickets?|karten|bilety?|liput)\s+(?:till|til|to|do|zu)\s+(?:\p{L}+\.?\s+)?$/iu;
// "until 28 February" and "-28/2": on now, but the first day is not printed.
function isOpenStart(tokens, start) {
  let index = start - 1;
  while (index >= 0 && (isFiller(tokens[index]) || tokens[index].range)) {
    // A text that opens with any "to" word has no first day either: "to 7 March".
    const opens = index === 0 || tokens[index - 1].type === "other";
    if (tokens[index].range && (UNTIL_WORDS.has(tokens[index].word) || opens)) return true;
    index -= 1;
  }
  return index === 0 && tokens[0].type === "dash";
}

function mentionsOf({ atoms, joins }, tokens, start, text, context) {
  const mentions = [];
  for (let i = 0; i < atoms.length; i += 1) {
    const first = atoms[i], last = joins[i] === "range" ? atoms[i += 1] : first;
    let value = null;
    if (last !== first) value = resolveRange(first, last, context);
    else {
      const single = resolveAtom(first, context);
      const open = i === 0 && isOpenStart(tokens, start) && !TICKETS_TO.test(text.slice(0, first.at)) || /^\s*ま[てで]/.test(text.slice(first.end));
      if (single && open) value = { start: single.day < context.today ? single.day : context.today, end: single.day, inferred: single.inferred, sure: single.sure, openStart: true };
      else if (single) value = { start: single.day, end: null, inferred: single.inferred, sure: single.sure };
    }
    if (value) mentions.push({ ...value, weak: first.weak && last.weak, at: first.at, stop: last.end });
  }
  return mentions;
}

// All printed days in order: { start, end|null, inferred, weak, openStart, at, stop }.
function findDates(printed, context) {
  // "£10, Sat 13 March" is one day, and what it costs.
  const text = fold(printed).replace(/[£$€¥]\s?\d+(?:[.,]\d+)*/g, (amount) => "x".repeat(amount.length)), tokens = tokenize(text, context), found = [];
  for (let index = 0; index < tokens.length;) {
    const chain = readChain(tokens, index);
    if (!chain) { index += 1; continue; }
    shareMonthsAndYears(chain.atoms);
    const mentions = mentionsOf(chain, tokens, index, text, context);
    found.push(...mentions);
    index = mentions.length || chain.atoms.some(atom => atom.month) ? chain.next : index + 1;
  }
  return found;
}

function findClocks(printed, context) {
  return tokenize(fold(printed), context).filter(token => token.type === "clock");
}

// "Wed: 7 pm; Fri and Sat: 9 pm": weekday (0 is Sunday) -> its first clock. Hours
// for the whole week tell when a door is open, not when something begins.
function weekdayClocks(printed, context) {
  const tokens = tokenize(fold(printed), context), found = new Map();
  let days = [], past = 0, told = false;
  const reset = () => { days = []; past = 0; told = false; };
  tokens.forEach((token, at) => {
    const day = token.weekday ?? token.weekly;
    if (day !== undefined && token.type !== "either") {
      if (told) reset();
      if (days.length && isRange(tokens[at - 1])) for (let between = days.at(-1); between !== day;) { between = (between + 1) % 7; days.push(between); }
      else days.push(day);
      past = 0;
    } else if (token.type === "clock" && days.length && !token.doors) {
      if (!told && !(token.endTime && days.length > 4)) for (const one of days) if (!found.has(one)) found.set(one, { time: token.time, end_time: token.endTime && token.endTime !== token.time ? token.endTime : null });
      told = true;
    } else if (["date", "day", "month", "either", "year"].includes(token.type) || (token.type === "word" && !token.filler && !token.and && !token.range && (past += 1) > 2)) reset();
  });
  return found;
}

// "Januari 2027" or a lone "Januari": the month for the days printed below it.
function findMonth(printed, context) {
  const tokens = tokenize(fold(printed), context).filter(token => !isGap(token));
  for (let i = 0; i < tokens.length; i += 1) {
    if (!isMonth(tokens[i]) || tokens[i - 1]?.type === "day" || tokens[i + 1]?.type === "day") continue;
    const year = [tokens[i + 1], tokens[i - 1]].find(token => token?.type === "year")?.year;
    if (year || tokens.length === 1) return { year: year || null, month: tokens[i].month + 1 };
  }
  return null;
}

// "Januari 2027" and "March" name a section of a list, never an event.
function isOnlyMonth(printed, context) {
  const tokens = tokenize(fold(printed), context).filter(token => !isGap(token));
  return tokens.length > 0 && tokens.length < 4 && tokens.some(isMonth) && tokens.every(token => isMonth(token) || token.type === "year" || token.type === "dash");
}

// "10 Do", "29 tirsdag", "dom": a square in a calendar, or an event with a short name.
function isOnlyDay(printed, context) {
  const { weekdays } = vocabulary(context.languages), words = fold(printed).match(/\p{L}+/gu) || [];
  return words.length === 1 && weekdays.has(words[0]) && !/\d{3}/.test(printed);
}

// Closed or free that day is said of a weekday, but not that the event is held then.
const CLOSED = "closed|except|excluding|stangt|stangda|utom|geschlossen|ausser|außer|fermee?s?|sauf|relache|cerrad[oa]s?|excepto|salvo|tancat|excepte|llevat|fechad[oa]|encerrad[oa]|exceto|chius[oa]|escluso|tranne|eccetto|gesloten|behalve|"
  + "lukket|undtagen|stengt|unntatt|suljettu|paitsi|zaprto|razen|zatvoreno|osim|zamkniete|nieczynne|oprocz|zavreno|krome|mimo|κλειστα|κλειστο|εκτος|kapali|haric";
const CLOSED_BEFORE = new RegExp(`(?<!\\p{L})(?:${CLOSED})[\\s:]*(?:(?:on|pa|le|les|am|los|la|op|om|v|w|ob)\\s+)?$`, "u");
const NOT_HELD_AFTER = new RegExp(`^[\\s:=(-]*(?:(?:${CLOSED}|free|gratis|fri|fritt|frei|kostenlos|gratuite?|libre|gratuito|libero|livre|ilmainen|brezplacno|besplatno|bezplatnie|zdarma|δωρεαν|ucretsiz)(?!\\p{L})|休|無料)`, "u");
const DAILY = /(?<!\p{L})(?:daily|every day|dagligen|alla dagar|varje dag|taglich|jeden tag|tous les jours|quotidiennement|todos los dias|a diario|cada dia|todos os dias|diariamente|tutti i giorni|ogni giorno|dagelijks|elke dag|dagligt?|hver dag|paivittain|joka paiva|vsak dan|svaki dan|svakodnevno|codziennie|denne|καθημερινα|her gun)(?!\p{L})|毎日/u;

// The weekdays a run is held on: [4] for "every Friday", [] for a rhythm that does
// not name its days, null when the text says nothing of the kind.
function heldOn(printed, context, range = null) {
  const text = fold(printed), words = vocabulary(context.languages);
  // Most texts say nothing weekly, and looking for a word is quicker than reading them again.
  if (!text.match(/\p{L}+/gu)?.some(word => words.weekly.has(word) || words.every.has(word) || WEEKLY_AFTER.has(word)) && !text.includes("毎週") || DAILY.test(text)) return null;
  const tokens = tokenize(text, context), groups = [...new Set(tokens.map(token => token.group).filter(Boolean))];
  if (!groups.length) return null;
  // "Tue–Sun 10–18, Thursdays until 20" is when the doors are open.
  const isHours = (token, at) => token.hours || isWeekday(token) && leadingWeekday(tokens, at) === at && tokens[at + 1]?.type === "clock";
  if (tokens.some(isHours)) return null;
  const clocks = tokens.filter(token => token.type === "clock" && !token.doors), earlier = clocks.filter(clock => clock.end <= groups[0].at).at(-1), later = clocks.find(clock => clock.at >= groups[0].end);
  if (earlier && later && (earlier.time !== later.time || earlier.endTime && later.endTime && earlier.endTime !== later.endTime)) return null;
  const isUnknown = (token, at) => token.type === "word" && !token.group && !token.filler && !token.range && !token.and && !token.every && !RHYTHM_WORDS.has(token.word) && !WEEKLY_NEAR.has(token.word)
    && !(OPEN_WORDS.has(token.word) && tokens[at + 1]?.type !== "clock");
  const unknown = (from, to) => tokens.filter((token, at) => at >= from && at < to && isUnknown(token, at)).length;
  const from = range ? tokens.findIndex(token => token.at >= range.at) : -1, past = range ? tokens.findIndex(token => token.at >= range.stop) : -1;
  const isAbout = ({ first, last, at, end }) => {
    if (CLOSED_BEFORE.test(text.slice(0, at)) || NOT_HELD_AFTER.test(text.slice(end))) return false;
    // "Thursdays until 20"
    const hour = tokens[last + 1]?.range && tokens[last + 2];
    if (hour?.type === "clock" || hour?.type === "day" && !isMonth(tokens[skip(tokens, last + 3)])) return false;
    if (from > last) return unknown(last + 1, from) <= 2 && !/¦|[.!?]\s+\p{Lu}/u.test(printed.slice(end, range.at));
    // A guided tour every Sunday says nothing about the exhibition's other days.
    let start = first, stop = last + 1;
    while (start > 0 && start !== past && text[tokens[start - 1].at] !== "¦") start -= 1;
    while (tokens[stop] && (["word", "dash"].includes(tokens[stop].type) || text[tokens[stop].at] === ":")) stop += 1;
    return unknown(start, first) === 0 && unknown(last + 1, stop) <= 1;
  };
  const said = groups.filter(isAbout);
  return !said.length ? null : said.some(group => group.rhythm) ? [] : [...new Set(said.flatMap(group => group.days))];
}

// "Every Friday, 18 December – 29 January" is seven evenings, not six weeks.
function onHeldDays(read) {
  if (!read?.held || !read.ends_on) return read;
  const { held, ...event } = read, days = [];
  for (let day = read.starts_on; day <= read.ends_on; day = addDays(day, 1)) if (held.includes(weekdayOf(day))) days.push(day);
  return days.length ? { ...event, starts_on: days[0], ends_on: null, dates: days.length > 1 ? days : null } : null;
}

// The words that make the next date a day for buying or signing up, not for going.
const PLEASE = "(?:\\s+\\p{L}+){0,3}\\s+";
const SALE_WORDS = [
  "on sale", "pre-?sales?", "ticket (?:release|sales?)", "tickets? (?:available |released )?(?:from|until)", "booking (?:opens?|from|until|closes?)", "early bird", "deadline", "closing date",
  `(?:book|register|registration|rsvp|sign up|reserve|apply|order)(?:${PLEASE}|\\s+)(?:by|before|until|no later than)`, "registration (?:opens?|closes?)", "rsvp",
  "biljettslapp(?:et)?", "biljetter(?:na)? slapps", "till salu", "forkop", "saljstart", "forsaljning(?:en|sstart)?", "senast", "anmalan (?:fore|innan|oppnar)", "sista anmalningsdag",
  "vorverkauf(?:sstart)?", "vvk", "(?:karten|ticket)(?:vor)?verkauf", "(?:tickets|karten) ab", `(?:anmeldung(?:en)?|anmelden)(?:${PLEASE}|\\s+)(?:bis|ab)`, "anmeldeschluss", "anmeldefrist", "spatestens", "fruhbucher",
  "en vente", "prevente", "ouverture (?:de la billetterie|des reservations|des inscriptions)", `(?:inscriptions?|reservations?|reservez|inscrivez-vous)(?:${PLEASE}|\\s+)(?:avant|jusqu'au|jusqu'a)`, "date limite", "au plus tard",
  "a la venta", "preventa", "venta (?:de entradas|anticipada)", `(?:inscripcion(?:es)?|reservas?)(?:${PLEASE}|\\s+)(?:antes|hasta)`, "fecha limite",
  "a la venda", "venda (?:anticipada|d'entrades|de bilhetes)", "inscripcions? (?:fins|abans)", "data limit", "a venda", "pre-?venda", `(?:inscricao|inscricoes)(?:${PLEASE}|\\s+)(?:ate|antes)`, "data limite",
  "in vendita", "prevendit[ae]", `(?:iscrizion[ei]|prenotazion[ei]|prenotare|iscriversi)(?:${PLEASE}|\\s+)(?:entro|fino)`, "entro", "scadenza",
  "in de verkoop", "(?:voor|kaart|ticket)verkoop", `(?:aanmelden|inschrijven|reserveren)(?:${PLEASE}|\\s+)(?:tot|t/m)`, "aanmelden voor", "uiterlijk",
  "billett?salg(?:et)?", "billettslipp", "for(?:hands)?salg", "senest", "(?:tilmelding|pamelding)(?:s?frist)?(?: \\p{L}+)? innen", "tilmeldingsfrist", "pameldingsfrist",
  "lipunmyynti", "ennakkomyynti", "viimeistaan", "predprodaja", "prodaja (?:vstopnic|ulaznica)", "[vu] prodaji", "prijave? do", "rok(?: za)? prijav[eou]", "najkasneje", "pretprodaja", "najkasnije",
  "przedsprzedaz", "sprzedaz biletow", "w sprzedazy", "(?:zapisy|zgloszenia|rejestracja) do", "najpozniej", "predprodej", "prodej vstupenek", "v prodeji", "(?:prihlasky|registrace|rezervace) do", "uzaverka", "nejpozdeji",
  "προπωληση", "(?:εγγραφες|κρατησεις) (?:εως|μεχρι)", "προθεσμια", "on satis", "bilet satis\\p{L}*", "satista", "son (?:basvuru|kayit)\\p{L}*",
].join("|");
// "On sale now, 13 March" is about the event's own day.
const NOW_WORDS = "now|nu|jetzt|maintenant|actuellement|ya|ahora|ara|ja|agora|ora|adesso|nyt|zdaj|sada|teraz|nyni|τωρα|simdi|lauft|open|slutsal[dt]|sold|ended";
const SALE_BEFORE = new RegExp(`(?:(?<!\\p{L})(?:${SALE_WORDS})(?!\\p{L})(?!\\s+(?:${NOW_WORDS})(?!\\p{L}))|(?:発売|販売開始)(?!中)日?|締切日?|予約開始日?)[\\s:.()]*は?(?:\\p{L}+[\\s:.()']+){0,3}$`, "u");
// "1月10日 10:00発売", "27.12. mennessä"
const SALE_AFTER = /^\s*(?:より|から|に)?\s*(?:(?:チケット|一般|先行|前売)*(?:発売|販売開始)(?!中)|締切|〆切|必着|予約開始|mennessa(?!\p{L}))/u;
const SALE_HINT = new RegExp(`(?<!\\p{L})(?:${SALE_WORDS})(?!\\p{L})|発売|販売開始|締切|〆切|必着|予約開始|mennessa`, "u");

// The text with those days, and their clocks, taken out.
function withoutSaleDays(printed, context) {
  const text = fold(printed);
  if (!SALE_HINT.test(text)) return printed;
  const clocks = findClocks(printed, context), blank = (value, { at, end }) => value.slice(0, at) + " ".repeat(end - at) + value.slice(end);
  const bare = clocks.reduce(blank, text);
  return findDates(printed, context).reduceRight((value, { at, stop }) => {
    if (!SALE_BEFORE.test(bare.slice(Math.max(0, at - 90), at)) && !SALE_AFTER.test(bare.slice(stop))) return value;
    const clock = clocks.find(next => next.at >= stop && /^[\s,]*(?:\p{L}{1,3}\.?\s+)?$/u.test(text.slice(stop, next.at)));
    return `${value.slice(0, at)}¦${value.slice(clock ? clock.end : stop)}`;
  }, printed);
}

const NO_CLOCK = { time: null, end_time: null };

// The occasion a text describes, in the fields of an event. Null without a date.
const readDateText = (printed, context) => onHeldDays(readOccasion(printed, context));

// The same, with a weekly season still as one run and its weekdays in `held`.
function readOccasion(printed, context) {
  const all = findDates(printed, context), strong = all.filter(mention => !mention.weak);
  const read = strong.length ? strong : all;
  if (!read.length) return null;
  // "31 May" beside "31/05/2025" is that same day, said twice.
  const mentions = read.filter(mention => !mention.inferred || mention.end || !read.some(other => !other.inferred && [other.start, other.end].some(day => day?.slice(5) === mention.start.slice(5))));
  const clocks = findClocks(printed, context).filter(clock => !clock.doors), first = clocks[0];
  const clock = first ? { time: first.time, end_time: first.endTime && first.endTime !== first.time ? first.endTime : null } : NO_CLOCK;
  // Different clocks on different days cannot be told apart in one field, so it stays empty.
  const shared = new Set(clocks.map(value => value.time)).size === 1 ? clock : NO_CLOCK;
  const base = { ends_on: null, dates: null, weak: !strong.length, open_start: false, year_inferred: mentions.some(mention => mention.inferred), year_sure: mentions.every(mention => mention.sure) };
  const ranges = mentions.filter(mention => mention.end > mention.start);
  if (ranges.length) {
    const range = ranges.find(value => value.end >= context.today) || ranges[0], last = clocks.at(-1);
    // A club night from 22:00 to 04:00 is one evening.
    if (daysBetween(range.start, range.end) === 1 && last !== first && last.time < first.time && last.time <= "12:00") {
      return { ...base, starts_on: range.start, time: first.time, end_time: last.time };
    }
    const held = heldOn(printed, context, range);
    return { ...base, ...(held && { held }), starts_on: range.start, ends_on: range.end, ...(range.openStart && !held ? NO_CLOCK : shared), open_start: Boolean(range.openStart), year_inferred: range.inferred, year_sure: range.sure };
  }
  const days = [...new Set(mentions.map(mention => mention.start))].sort();
  return days.length === 1 ? { ...base, starts_on: days[0], ...clock } : { ...base, starts_on: days[0], dates: days, ...shared };
}

// ---- Stamps written by machines -----------------------------------------

const zoneFormats = new Map();
function localParts(instant, timezone) {
  try {
    if (!zoneFormats.has(timezone)) {
      zoneFormats.set(timezone, new Intl.DateTimeFormat("en-CA", { timeZone: timezone, hourCycle: "h23",
        year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }));
    }
    const parts = Object.fromEntries(zoneFormats.get(timezone).formatToParts(instant).map(part => [part.type, part.value]));
    return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
  } catch { return null; }
}

const STAMP = /^\s*(20\d\d)(?:-(\d\d?)-(\d\d?)|(\d\d)(\d\d))(?:[T ](\d\d):?(\d\d)(?::?\d\d(?:[.,]\d+)?)?\s*(Z|UTC|[+-]\d\d(?::?\d\d)?)?)?\s*$/i;

// An ISO stamp or an epoch as the place's own day and clock. `written` keeps the
// digits of the stamp, since many sites print local time and call it UTC.
function readStamp(value, { timezone = null }) {
  if (typeof value === "number" || /^\d{10}(?:\d{3})?$/.test(String(value))) {
    const number = Number(value);
    if (number < 1.5e9 || number > 4e12 || number > 4e9 && number < 1.5e12) return null;
    const instant = new Date(number > 1e11 ? number : number * 1000), iso = instant.toISOString();
    const written = { date: iso.slice(0, 10), time: iso.slice(11, 16) };
    return { ...(timezone && localParts(instant, timezone) || { date: written.date, time: null }), written, instant: true, utc: true };
  }
  const match = String(value ?? "").match(STAMP);
  const date = match && dayOf(+match[1], +(match[2] || match[4]), +(match[3] || match[5]));
  if (!date) return null;
  const [hour, minute, offset] = match.slice(6);
  const time = hour === undefined ? null : clockValue(hour, minute);
  const written = { date, time };
  if (!time || !offset) return { ...written, written, instant: false, utc: false };
  const zone = /^(?:Z|UTC)$/i.test(offset) ? "+00:00" : offset.replace(/^([+-]\d\d):?(\d\d)?$/, (_, hours, minutes) => `${hours}:${minutes || "00"}`);
  const utc = /00:00$/.test(zone), instant = new Date(`${date}T${time}:00${zone}`);
  // Without a known zone, UTC digits are nobody's wall clock.
  if (!timezone) return { date, time: utc ? null : time, written, instant: true, utc };
  return { ...(localParts(instant, timezone) || written), written, instant: true, utc };
}

module.exports = { addDays, dateContext, dayOf, daysBetween, findClocks, findDates, findMonth, fold, heldOn, isOnlyDay, isOnlyMonth, onHeldDays, readDateText, readOccasion, readStamp, weekdayOf, weekdayClocks, withoutSaleDays };
