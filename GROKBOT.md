# Grok Bot: TFT meta refresh

Own this job for the ad-free TFT overlay on this PC.

## Output file

Write JSON to both of these when you can:

- Cloud computer: `/workspace/tft-overlay/meta.json`
- This PC, if local execution is allowed: `C:\Users\stand\tft-overlay\data\meta.json`

The overlay also refreshes itself from public sources. Your file wins when it is newer.

## Schema

```json
{
  "source": "grokbot",
  "set": "TFTSet19",
  "setName": "Set 19",
  "patch": "19.2b",
  "updatedAt": "ISO-8601",
  "rankFilter": "DIAMOND+",
  "comps": [
    {
      "id": "cluster-or-slug",
      "name": "Juggernaut Ashe",
      "tier": "S",
      "style": "lvl 6",
      "avgPlace": 4.16,
      "top4Rate": 0.58,
      "winRate": 0.09,
      "playRate": 0.21,
      "games": 22000,
      "units": [{ "apiName": "DA_Ashe19", "name": "Ashe", "cost": 2, "carry": true }],
      "traits": [{ "apiName": "DA_Juggernaut19", "name": "Juggernaut", "count": 4 }],
      "carries": ["Ashe"],
      "items": [{ "unit": "Ashe", "items": ["Deathblade", "Giant Slayer", "Last Whisper"] }]
    }
  ]
}
```

Tiers: `S+`, `S`, `A`, `B`, `C`. Keep at least the top 25 comps by average place.

## Sources

Prefer live stats, then guides if stats are down:

1. `https://api-hc.metatft.com/tft-comps-api/comps_data?queue=1100&patch=current`
2. `https://api-hc.metatft.com/tft-comps-api/comps_stats?queue=1100&patch=current&days=3&rank=DIAMOND,MASTER,GRANDMASTER,CHALLENGER`
3. `https://data.metatft.com/lookups/TFTSet19_latest_en_us.json` for names, costs, recipes
4. Fallback pages: `https://www.metatft.com/comps`, `https://tftup.com/meta-comps-tier-list`, `https://www.pivottft.com/comps/`

Also check the live TFT patch string. A new patch is any change from the `patch` field already stored in `meta.json`.

## Failure rule

If every source is down, do not invent comps and do not overwrite a good file with empty data. Report the failure in chat.
