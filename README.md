# Rafa Koralowa 3D — Fotorealistyczne Akwarium Morskie (iPhone 15 / Safari WebGL 2)

Interaktywna, fotorealistyczna symulacja 3D morskiego akwarium rafowego działająca bezpośrednio we wbudowanej przeglądarce **Safari na iPhonie** (bez instalowania dodatkowych aplikacji z App Store).

## Główne cechy optyki i symulacji
- **Potok HDR Half-Float (FP16) + ACES Filmic:** projektowany pod nieskończony kontrast ekranu **OLED Super Retina XDR** w iPhonie 15 z ditheringiem eliminującym pasmowanie błękitów.
- **Fizyka zbiornika OptiWhite i wody:** bezramkowe szkło z odbiciami Fresnela (`IOR = 1.52`), szmaragdowym szlifem krawędzi, meniskiem kapilarnym, oknem Snella (*Snell's Window*) i całkowitym wewnętrznym odbiciem (*TIR*) od spodu falującej tafli.
- **Kaustyka z dyspersją chromatyczną RGB i prawo Beera-Lamberta:** dynamiczna siatka kaustyki LED rzucana na piasek aragonitowy, porowatą żywą skałę (*Marco Rock*), koralowce i grzbiety ryb.
- **Widmo LED Reef + Fluorescencja aktyniczna 450 nm:** płynne przejścia między *Pełnią dnia 14 000 K*, *Zachodem rafowym*, *Aktyniką 450 nm* (wzbudzającą białka fluorescencyjne GFP/RFP w koralowcach i ukwiałach) oraz *Nocą księżycową*.
- **Żywy ekosystem rafowy (modele PBR `.glb` + animacja w Vertex Shaderze GLSL):**
  - para błazenków (*Amphiprion ocellaris*) żyjąca w symbiozie z falującym ukwiałem *Entacmaea quadricolor*,
  - pokolec królewski (*Paracanthurus hepatus*), pokolec żółty (*Zebrasoma flavescens*) i ławica chromisów (*Chromis viridis*) z unikaniem przeszkód po 3D polu odległości (`ReefSDF`),
  - koralowce *Acropora*, talerzowe *Montipora*, mózgowe *Diploria* (rzeźbione reakcją-dyfuzją Graya-Scotta), falujące *Euphyllia* oraz ogrody *Zoanthus*.

## Sterowanie dotykowe na iPhone 15
- **1 palec:** płynny obrót kamery wokół rafy (lub rozglądanie się od wewnątrz).
- **Uszczypnięcie 2 palcami (Pinch):** przybliżenie optyczne z płynnym zanurzeniem przez szybę do wnętrza wody.
- **Podwójne stuknięcie (2× tap) w koralowiec, ukwiał lub rybę:** tryb **Makro** z filmowym rozmyciem tła (*Bokeh Depth-of-Field*) i śledzeniem wybranej ryby.
- **Pełny ekran bez paska Safari (opcjonalnie):** w Safari stuknij *Udostępnij* → *Dodaj do ekranu początkowego*, aby uruchamiać akwarium na 100% ekranu OLED z aktywną blokadą wygaszania (`Screen Wake Lock API`).

## Uruchomienie lokalne
```bash
npm install
npm run dev
```

Regeneracja modeli 3D PBR `.glb` i ikon PWA:
```bash
python3 scripts/bake_reef_models.py
```
