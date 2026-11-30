# RemoteMaster – idéer framåt

## Installationsguide i värdappen (första start)

En snygg steg-för-steg-guide när värdappen startas första gången:

> **Gör datorn redo för RemoteMaster**
> Några Windows-inställningar behöver ändras för att det ska fungera bra.
> **Vill du använda våra förinställningar?** Dina nuvarande inställningar kanske inte fungerar.
> [Använd förinställningar] [Visa vad som ändras] [Hoppa över]

Varje steg visar nuvarande värde → rekommenderat värde, och kan ångras.

Förinställningar att erbjuda:

- **Strömsparläge: Aldrig** när datorn är inkopplad (annars är värden offline när datorn sover).
  Skärmen får fortfarande släckas.
- **Starta med Windows** (dold vid klockan).
- **Schemalagd väckning** före rasterna (Schemaläggaren, "Väck datorn för att köra uppgiften"),
  för den som vill att datorn sover resten av dagen. Fråga efter rasttider.
- **Wake-on-LAN** (avancerat): kolla nätverkskort/BIOS, bara sladd. Kräver något hemma som skickar paketet.
- **Brandvägg**: tillåt RemoteMaster (UDP) så direktanslutning lyckas oftare.
- **Kör som administratör** (valfritt) så att även program som körs som admin kan styras.

Och en motsvarande checklista för **klienten** (laptopen), visad på webben:

- Stäng av "Inaktivera styrplattan medan du skriver" (annars fryser kameran när man håller W).
- Pekdon: Trackpad, kvalitet: Mellan på hotspot/skol-wifi.

## Övrigt

- Wake-on-LAN-knappen ("Väck via LAN") i webben.
- Byter man lösenord ändras kontonyckeln: värden behöver logga in igen. Visa ett tydligt
  meddelande i stället för "Datorn svarar inte".
- Flera skärmar: välj vilken skärm som delas.
- Se Cloudflare-förbrukningen (relä-GB) direkt i värdappen.
