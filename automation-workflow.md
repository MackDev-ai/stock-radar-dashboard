# Automatyczny pipeline monitoringu spolek

Cel: codziennie aktualizowac radar spolek, wykrywac zmiany, generowac dashboard i raporty researchowe bez recznego zbierania danych. System nie podejmuje decyzji inwestycyjnych. Ma filtrowac szum i wskazywac, co trzeba przeczytac.

## 1. Warstwy systemu

### Warstwa A - konfiguracja

Pliki:

- `monitoring-config.json` - watchlista, progi alertow, tickery Yahoo/FMP, teza, ryzyko.
- `research-decisions.csv` - reczna kolejka decyzji: Candidate, Waiting, Monitor, Needs review.
- `monitoring-events.csv` - kalendarz wynikow, konferencji, dat przegladu.
- `manual-fundamentals.csv` - opcjonalne fundamenty, gdy darmowy FMP nie daje ratios/statements.
- `political-trades.csv` - reczny import transakcji politykow z House/Senate/OGE albo agregatorow.

Zasada: konfiguracja i decyzje sa jawne w plikach. Automat moze liczyc score, ale nie powinien sam trwale zmieniac decyzji bez recznej kontroli.

### Warstwa B - pobieranie danych

Aktualne zrodla:

- Yahoo Chart - ceny dzienne, 52w high/low, momentum, zmiennosc.
- FMP Starter - profil, fundamenty, kalendarz wynikow, historia wynikow, prognozy analitykow, ceny docelowe, konsensus rekomendacji i newsy.
- SEC EDGAR - 10-K, 10-Q, 8-K, 20-F, 6-K i tekst filingow.
- SEC EDGAR Form 4 - insider buys/sells dla spolek z watchlisty.
- Manual CSV - ratios/wycena, jesli brak dostepu API.

SEC ma limit ruchu. Moduly SEC powinny pracowac wolno i stabilnie: niewiele dokumentow na ticker, opoznienie miedzy requestami i cache stanu w `data/`.

Kontrola limitow FMP:

- Profil i fundamenty sa odtwarzane z ostatniego publicznego snapshotu oraz lokalnego cache.
- Dzisiejszy limit 60 oznacza liczbe spolek w rotacji deep, a nie 60 requestow; jedna spolka moze wymagac kilku endpointow.
- Dane deep z poprzednich rotacji pozostaja przy spolce, dlatego pokrycie calego uniwersum narasta z dnia na dzien.
- Dashboard pokazuje liczbe faktycznych requestow FMP z kazdego przebiegu.
- Yahoo jest podstawowym źródłem cen. Awaryjne pobrania kursów amerykańskich przez FMP zużywają dodatkowe zapytania poza rotacją 60 spółek.
- Warstwa katalizatorow zuzywa typowo 86 requestow: 1 kalendarz, 5 paczek newsow i 80 zapytan szczegolowych dla 20 spolek.
- Szczegoly katalizatorow maja rotacje 10 priorytetow + 10 pozostalych spolek. Kontrakt danych blokuje przebieg powyzej 110 requestow tej warstwy.

### Warstwa C - obliczenia

Skrypt:

```powershell
node .\scripts\update-monitoring.js
```

Liczy:

- drawdown od high 52w,
- momentum 5/20/60/120/252d,
- volatility 60d annualized,
- alerty cenowe,
- alerty fundamentalne, jesli dane sa dostepne,
- slowa-klucze w najnowszym filing SEC,
- `catalystScore` -15..15 z wynikow, rewizji prognoz, konsensusu i newsow,
- `researchScore` 0-100,
- `nextStep`: DEEP_DIVE, CHECK_PULLBACK, RISK_REVIEW, READ_FILING, CATALYST_REVIEW, TRACK,
- decyzje z `research-decisions.csv`.

Wyniki:

- `data/monitoring-data.js`
- `data/monitoring-history.json`
- `data/alerts.json`
- `daily-report.md`
- `alerts.md`
- `new-filings.md`
- `sec-analysis.md`
- `elite-flow-report.md`

### Warstwa D - dashboard

Plik:

- `monitoring-dashboard.html`

Widoki:

- metryki portfela radarowego,
- Top radar,
- Agenda dzienna,
- tabela watchlisty,
- filtry po statusie, akcji, kroku i decyzji,
- szczegoly spolki,
- linki SEC,
- elite flow z Form 4,
- wykres ceny.

### Warstwa E - deep dive

Skrypt:

```powershell
node .\scripts\generate-deep-dive.js DECISIONS
```

Tryby:

- `ETN` - pojedyncza spolka.
- `CANDIDATES` - tylko status Candidate.
- `DECISIONS` - kanoniczna kolejka decyzji uzywana przez automatyczny pipeline.
- `ALL` - cala watchlista.

Wyniki:

- `research/deep-dives/*.md`

### Warstwa F - wycena scenariuszowa

Skrypt:

```powershell
node .\scripts\valuation-scenarios.js
```

Wynik:

- `research/valuation-scenarios.md`

Na razie model ma ETN. Kolejne spolki trzeba dodac po zebraniu guidance/EPS/FCF.

### Warstwa G - elite flow

Skrypt:

```powershell
node .\scripts\update-elite-flow.js
```

Automatycznie:

- sprawdza najnowsze SEC Form 4 dla spolek z watchlisty,
- wyciaga insider buys, sells, grants i option exercises,
- liczy prosty score sygnalu,
- laczy sygnal z drawdownem i statusem distressed,
- zapisuje `data/elite-flow-data.js` i `elite-flow-report.md`.

Ręcznie:

- `political-trades.csv` sluzy do wpisow z House/Senate/OGE albo agregatorow.
- Polityczne disclosures sa opoznione, wiec traktujemy je jako sygnal sektorowy, nie timing.

## 2. Obecny automatyczny przebieg

`run-monitoring.ps1` uruchamia teraz:

```powershell
node .\scripts\update-monitoring.js
node .\scripts\generate-deep-dive.js DECISIONS
node .\scripts\valuation-scenarios.js
node .\scripts\generate-sector-radar.js
node .\scripts\update-elite-flow.js
```

Czyli jedno odpalenie:

1. Pobiera dane.
2. Aktualizuje dashboard.
3. Aktualizuje alerty.
4. Aktualizuje raport dzienny.
5. Generuje deep dive dla kandydatow.
6. Generuje scenariusze wyceny.
7. Generuje sektorowy radar okazji.
8. Generuje elite-flow report dla insiderow i recznych political trades.

## 3. Harmonogram

### Tryby GitHub Actions

Produkcja korzysta z czterech workflow GitHub Actions.

- `Stock Radar Update` (`.github/workflows/stock-radar.yml`) - pełny skan. Pobiera FMP/SEC/ceny, generuje deep dive, wyceny, sector radar, elite flow, wysyła Telegram i publikuje dashboard.
- `Filing Watch` (`.github/workflows/filing-watch.yml`) sprawdza SEC, publikuje zmiany na Cloudflare i wysyła alerty z zachowaniem ostatniego skanu rynku.
- `Dashboard UI Deploy` (`.github/workflows/dashboard-ui.yml`) buduje dashboard z zapisanych danych. Publikuje wyłącznie na GitHub Pages, jeśli są włączone.
- `Cloudflare Pages Deploy` (`.github/workflows/cloudflare-pages.yml`) - reczny zapasowy deploy ostatniego poprawnego snapshotu; nie uruchamia drugiego skanu rynku.

Po zmianie HTML, CSS lub JavaScript dashboardu uruchom `Cloudflare Pages Deploy`. Po zmianie danych wejściowych, listy spółek lub zasad oceny uruchom `Stock Radar Update`.

### Kontrola produkcji

Stock Radar Update ma zaplanowany start o 22:25 UTC od poniedziałku do piątku. Ponowna kontrola wypada o 05:37 UTC od wtorku do soboty. Oba terminy pomijają skan, jeśli opublikowano już poprawną sesję. GitHub może opóźnić start. Zadanie Windows pełni funkcję lokalną.

Filing Watch sprawdza SEC co cztery godziny w dni robocze UTC. Po publikacji wysyła Telegram. Potwierdzone części zapisuje jako skróty w pamięci podręcznej GitHub Actions. Po utracie odpowiedzi Telegrama ponowienie może dostarczyć wiadomość drugi raz. Przy przekroczeniu limitu analizy pozostałe raporty zachowują status nieprzetworzonych do kolejnej kontroli.

Skan najpierw sprawdza Yahoo, następnie ponawia brakujące kursy z innym zakresem. Dla symboli amerykańskich sprawdza też FMP EOD. Wymaga aktualnego SPY, pozycji i oczekujących zleceń obu portfeli oraz co najmniej 95% aktualnych kursów. Błąd zatrzymuje publikację. Ostatni poprawny raport pozostaje dostępny z pierwotną datą.

1. Sprawdź [stan publikacji](https://stock-radar-dashboard-biw.pages.dev/health.json) oraz [niezależny monitor](https://stock-radar-watchdog.blossom-share.workers.dev/health). Pole `session` oznacza sesję cen, `filingAt` ostatnią kontrolę SEC, a `checkedAt` czas sprawdzenia w milisekundach od epoki Unix. Monitor zwraca HTTP 200, gdy bieżący odczyt (`live`) i ostatnia kontrola automatyczna (`last`) są poprawne, a od kontroli upłynęło mniej niż 35 minut. Odczyt tej strony nie aktualizuje `last`.
2. Worker sprawdza publikację co 15 minut. Daje skanowi rynku 9 godzin po wymaganym zamknięciu z buforem 15 minut, a SEC 30 godzin z wydłużeniem na weekend. Dwie kolejne nieudane kontrole powodują alert, a poprawna kontrola kończy incydent. Worker nie uruchamia skanów.
3. W razie błędu sprawdź etap w [Actions](https://github.com/MackDev-ai/stock-radar-dashboard/actions). Po naprawie uruchom Stock Radar Update. Parametr `skip_telegram` pomija powtórny raport. Porównaj `generatedAt`, `fresh`, `total`, `benchmark` i `delayed` z logiem skanu. Potwierdź powrót monitora do HTTP 200.
4. Po zmianie kodu monitora lub współdzielonego kalendarza uruchom `node scripts/check-reliability.js`, następnie w kontekście konta radaru `npx wrangler@4.42.0 deploy --config watchdog/wrangler.toml`. Sekrety bota pozostają w Cloudflare.

### Test nowych wejść w USA

[Test wejść](https://stock-radar-dashboard-biw.pages.dev/#entryView) korzysta z nowych przejść na INWESTUJ po aktywacji. Stan eksperymentu znajduje się w polu `entryTrial` w `data/verdict-ledger.json`. Podsumowanie jest w danych dashboardu i raporcie dziennym. Pole `entryTrial` w `health.json` zawiera datę startu, czas ostatniej oceny, liczbę sygnałów i par po 20 sesjach oraz status. Pierwsze uruchomienie przez Cloudflare Pages Deploy z opcją `start_entry_trial` dodaje pusty rejestr do spójnej publikacji. Powtórzenie zachowuje stan. Kolejne pełne skany w Stock Radar Update aktualizują go automatycznie. Publikacja SEC oraz ponowne wdrożenia UI przenoszą stan bez dopisywania zdarzeń.

1. Dla każdej nowej decyzji zapisujemy identyfikator, cenę i datę, średnią SPY z 50 zamknięć, daty wejścia i wyjść. Nie odtwarzamy wcześniejszych werdyktów. Wycofanie przed otwarciem, nieaktualne dane, brak średniej, spóźniona decyzja i luka powyżej 3% wykluczają sygnał z obu wariantów. Dzień pierwszego zakupu jest pierwszą sesją okna.
2. Wariant bazowy przeznacza całą planowaną kwotę na zakup na pierwszym otwarciu. Nowy wariant ustala limit na 50% kwoty, jeżeli zamknięcie SPY w sesji sygnału jest poniżej średniej. W pozostałych przypadkach limit wynosi 100%. Kupuje połowę limitu. Drugą połowę kupuje na kolejnym otwarciu tylko po potwierdzeniu tej samej decyzji w aktualnym skanie po pierwszej sesji i przed drugim otwarciem. Dla tej części lukę mierzymy względem ceny z potwierdzenia. Brak skanu, wycofanie lub luka powyżej 3% zostawia resztę w gotówce. Brak ceny do rozliczenia wymaga uzupełnienia i jest oznaczony osobno.
3. Każdy sygnał ma taką samą wagę. Koszt w obie strony to założone 10 punktów bazowych od każdej zainwestowanej kwoty, również dla SPY. Gotówka ma zerowy zwrot. Stosujemy skorygowane kursy otwarcia i zamknięcia, jeżeli są dostępne. Wspólne daty zamknięcia po 5, 20 i 60 sesjach pozwalają ocenić różnicę w punktach procentowych. Dodatkowy wariant zamyka każdą część po jej własnych 20 sesjach. Wynik jest dostępny po 21. sesji. Trafienie oznacza dodatni zwrot powyżej SPY.
4. Porównanie dotyczy reguł wejścia. Pomija limity pozycji, wcześniejsze sprzedaże i stopy portfela. Kontrola obliczona po fakcie stosuje stałe zaangażowanie równe średnio wykorzystanemu w danym oknie. Pokazujemy też sam filtr rynku i sam podział na części. Próg 30 par z 15 dni dla 20 sesji oznacza gotowość do przeglądu. Okna mogą się pokrywać, a przekroczenie progu nie dowodzi przewagi. Zmiana produkcyjnych reguł wymaga osobnej decyzji.

Stan i logikę sprawdza `node scripts/check-entry-trial.js`. Zmiana parametrów wymaga wersjonowania reguł i migracji zapisanych danych. Jeśli stan zniknie, odtwórz ostatnią spójną publikację z Cloudflare przed następnym skanem.

### Interpretacja wyników

Raport dzienny zawiera osobny audyt sygnałów USA po 5, 20 i 60 sesjach. Liczy wyniki brutto od pierwszego otwarcia po sygnale i po sesji bazowej, na zgodnych datach z SPY. Starsze statystyki zmian werdyktów w dashboardzie liczą od ceny referencyjnej. Zapisane wcześniej transakcje symulowane zachowują oryginalną wycenę. Pole `methodology.executionVersionSince` w rejestrze wskazuje, od kiedy wymagane jest otwarcie po chwili utworzenia zlecenia.

### Tygodniowo

Ręcznie albo dodatkowym taskiem:

- przejrzec `daily-report.md`,
- przejrzec `elite-flow-report.md`,
- otworzyc dashboard,
- sprawdzic `Candidate` i `Needs review`,
- uaktualnic `research-decisions.csv`.

### Miesiecznie / po wynikach

- uzupelnic `manual-fundamentals.csv`,
- dodac scenariusze wyceny dla kolejnych spolek,
- przepisac `decision_note` i `invalidation_trigger`.

## 4. Docelowy workflow decyzyjny

1. Automat znajduje ruchy ceny, filing SEC, wyniki, rewizje prognoz, newsy i ranking.
2. Dashboard pokazuje `Top radar`.
3. `daily-report.md` mowi, co trzeba przeczytac.
4. Deep dive zbiera dane w jednym miejscu.
5. Czlowiek zmienia `research-decisions.csv`.
6. Kolejny przebieg zachowuje decyzje i przelicza score.

Najwazniejsza zasada: score jest sygnalem, decyzja jest osobnym statusem.

### Walidacja przez model shadow

Po wyliczeniu decyzji glownej pipeline uruchamia niezalezny model `shadow`. Model ten porownuje momentum spolki z rezimem calego tematu i zapisuje osobny werdykt, historie zdarzen oraz portfel papierowy. Nie zmienia Telegrama, glownego rankingu ani decyzji glownej.

Porownanie odbywa sie na tych samych cenach zamkniecia i horyzontach 5, 20 oraz 60 sesji. Dashboard pokazuje aktualne rezimy tematow, roznice miedzy modelami i wyniki portfela `shadow`. Dopiero stabilna przewaga na wystarczajacej probie moze uzasadnic reczna zmiane regul modelu glownego.

Bramka porownawcza uzywa tylko rozbieznych decyzji. Status `COLLECTING` oznacza za mala probe, `HOLD` wystarczajaca probe bez stabilnej przewagi, a `REVIEW_READY` spelnienie wszystkich warunkow do recznego audytu. Telegram wysyla ten wynik tylko przy pierwszym osiagnieciu dojrzalego statusu `HOLD` albo `REVIEW_READY`; nie powtarza go przy kazdym przebiegu.

## 5. Co trzeba dodac dalej

### Priorytet 1

- Dodac modele wyceny dla Schneider, CEG, Prysmian i Hubbell.
- Dodac `manual-fundamentals.csv` z P/E, EV/EBITDA, FCF yield, net debt/EBITDA.
- Dodac progi alertow na valuation, nie tylko na cene.

### Priorytet 2

- Dodac transkrypcje earnings calls i automatyczne porownanie guidance kwartal do kwartalu.
- Dodac tygodniowy raport porownawczy zmian score i katalizatorow.
- Dodac eksport CSV z rankingiem.

### Priorytet 3

- Powiadomienia email/Slack/Teams.
- Baza danych zamiast plikow JSON.
- Integracja z Notion/Airtable do pracy researchowej.

## 6. Minimalna wersja bez platnego API

Mozna dzialac tak:

- ceny z Yahoo,
- profile z FMP free z cache,
- SEC z EDGAR,
- fundamenty recznie raz na miesiac,
- decyzje recznie w `research-decisions.csv`,
- political trades recznie w `political-trades.csv`,
- automatyczny dashboard i raporty codziennie.

To jest obecnie najlepszy stosunek wartosci do kosztu.

## 7. Wersja docelowa z API

Pelniejsze API ma sens dopiero, gdy chcemy automatycznie pobierac:

- income statement,
- balance sheet,
- cash flow,
- ratios TTM,
- key metrics TTM,
- analyst estimates,
- earnings calendar.

Wtedy scoring moze uwzgledniac:

- ROIC,
- FCF yield,
- growth durability,
- leverage,
- valuation vs history,
- earnings revisions.

## 8. Operacyjna instrukcja

Codziennie:

```powershell
.\run-monitoring.ps1
```

Otworz dashboard:

```powershell
.\open-dashboard.ps1
```

Po przegladzie:

1. Zmien `research-decisions.csv`.
2. Opcjonalnie uzupelnij `manual-fundamentals.csv`.
3. Odpal `.\run-monitoring.ps1`.
4. Przeczytaj `daily-report.md`.
