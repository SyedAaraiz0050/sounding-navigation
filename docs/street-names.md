# Street spelling in St. John’s

A typo in the first letter of a street is easy to miss with a prefix search. The address lookup compares the entered street with in-region geocoding results and preserves the civic number, street type and direction. It recognizes abbreviations such as “St” and “Street”. A changed spelling requires an explicit choice. An address with a different house number cannot qualify.

If geocoding returns no plausible match, the server looks for a single closest name in a local street directory. It allows one edit for names of four to seven letters and two for longer names. Swapping adjacent letters counts as one edit. Short names, exact entries, ties and unknown municipalities do not produce a second query. A candidate must be independently verified by a second geocode through the usual admission and quota checks. Denied access, provider failures and exhausted allowances do not initiate a spelling retry.

## Data and licence

Contains information licensed under the [Open Government Licence – Canada](https://open.canada.ca/en/open-government-licence-canada/). The source is Statistics Canada’s [National Road Network, GeoBase series](https://open.canada.ca/data/en/dataset/3d282116-e556-400c-9306-ca1a3cada77f), [Newfoundland and Labrador GeoPackage](https://geo.statcan.gc.ca/nrn_rrn/nl/nrn_rrn_nl_GPKG.zip), English edition 7.0. Road-segment metadata reports 24 October 2018. This older index is useful for spelling and may omit changed or newer streets. A street name does not establish that a house number exists. Statistics Canada does not endorse this application.

The server reads 1,349 sorted, deduplicated public street names from [the directory](../knowledge/streets.json). There are no house numbers, coordinates, user queries or saved Google results in the file. The JSON is bundled only with the server. Nothing is sent to Statistics Canada at runtime.

## Reproducing the extract

The source ZIP retrieved 18 December 2026 had SHA-256 `5250ddf9e017ea0f3caa6e2eff11c382cad4ff021875ae1a4ecad169ef946270`. Its public download can change. To reproduce this revision, use that English file and Python 3.10+ in a scratch directory. A newer release warrants a coverage and licence check before replacing the data.

```python
import json, pathlib, re, sqlite3

db = sqlite3.connect("file:NRN_NL_7_0_GPKG_en.gpkg?mode=ro&immutable=1", uri=True)
types = set(("Place Street Road Avenue Drive Highway Lane Crescent Court Hill Square "
             "Cove Line Terrace Boulevard Extension Path Heights Loop Way Turn Circle Row Close").split())
streets = set()
for side in ("L", "R"):
    sql = f"SELECT DISTINCT {side}_STNAME_C FROM NRN_NL_7_0_ROADSEG WHERE {side}_PLACENAM = ?"
    for (name,) in db.execute(sql, ("St. John's",)):
        name = (name or "").strip()
        if " " in name and re.fullmatch(r"[A-Za-z '\-.]+", name):
            if re.sub(r" (North|South|East|West)$", "", name).split()[-1] in types:
                streets.add(name)
pathlib.Path("streets.json").write_text(
    json.dumps(sorted(streets), ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n"
)
```

The LF-terminated extract had SHA-256 `9921fe9a7bef757f942e369495c3b4112b9cf29df9f3823a8e7e0c2304c968ae`. Run `npm exec -- vitest run tests/address.test.ts` for offline checks with synthetic provider replies.
