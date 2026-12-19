# Verified local search hints

Checked on 18 December 2026 in St. John’s. Search hints refine a small number of ambiguous abbreviations. They do not insert a place or predict its coordinates. The user sees the original wording, can inspect the expanded name and chooses a fresh Google result. An unmatched alias produces no suggestion. The user can still enter a more specific place.

| Entered phrase | Search intent | Basis |
| --- | --- | --- |
| MUN | Memorial University of Newfoundland | [St. John’s campus](https://www.mun.ca/university-calendar/st-johns-campus/) |
| MUN Centre or Memorial University Centre | University Centre on the St. John’s campus | [University Centre and Smallwood naming](https://www.mun.ca/university-calendar/st-johns-campus/) |
| MUN Library or Memorial Library | Queen Elizabeth II Library | [Memorial University Libraries identifies its central library](https://www.library.mun.ca/qeii/) |

Exact patterns prevent a different venue such as the Health Sciences Library from being rewritten. A large complex can have multiple road access points. Before a route exists the marker uses the selected place position. After routing, numbered pins use the provider’s driving geometry. A material difference from the place position is flagged for review. The driving endpoint makes no guarantee about entrances or accessible parking.

For a named chain such as Tim Hortons, a location bias is centred on the preceding chosen stop when the user requests the nearest branch. The server requests up to 20 results in one call, filters for the name and local area, and orders the returned candidates by straight-line distance. It shows at most three. A [Places text search](https://developers.google.com/maps/documentation/places/web-service/text-search) is relevance-based for a brand. It cannot establish that every branch was returned, a kiosk is open, or a specific branch is the shortest drive. A separate route estimate requires a selected result. A search for a large park can also return an entrance, campground or other named site. Check the selected name.
