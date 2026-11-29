/**
 * Established US retailers whose listings are trusted as sellers (not as
 * prices: prices are still verified). Extend freely; matching is by
 * registrable domain, so "www." and subdomains are handled.
 */
export const KNOWN_RETAILERS: ReadonlyArray<string> = [
  // General / big box
  "amazon.com",
  "target.com",
  "walmart.com",
  "costco.com",
  "samsclub.com",
  "bestbuy.com",
  "kohls.com",
  "macys.com",
  "nordstrom.com",
  "jcpenney.com",
  "bjs.com",
  "qvc.com",
  // Home, furniture, kitchen
  "wayfair.com",
  "allmodern.com",
  "birchlane.com",
  "jossandmain.com",
  "ikea.com",
  "homedepot.com",
  "lowes.com",
  "crateandbarrel.com",
  "cb2.com",
  "westelm.com",
  "potterybarn.com",
  "williams-sonoma.com",
  "rh.com",
  "article.com",
  "burrow.com",
  "floydhome.com",
  "castlery.com",
  "worldmarket.com",
  "containerstore.com",
  "surlatable.com",
  "bedbathandbeyond.com",
  "overstock.com",
  "anthropologie.com",
  "urbanoutfitters.com",
  "lumens.com",
  "ylighting.com",
  "hermanmiller.com",
  "steelcase.com",
  "dwr.com",
  "brooklinen.com",
  "parachutehome.com",
  "boll-and-branch.com",
  "casper.com",
  "tuftandneedle.com",
  "purple.com",
  "saatva.com",
  "acehardware.com",
  "menards.com",
  "zgallerie.com",
  "arhaus.com",
  "roomandboard.com",
  // Clothing, shoes, accessories
  "uniqlo.com",
  "gap.com",
  "oldnavy.com",
  "bananarepublic.com",
  "jcrew.com",
  "madewell.com",
  "everlane.com",
  "llbean.com",
  "landsend.com",
  "patagonia.com",
  "rei.com",
  "nike.com",
  "adidas.com",
  "newbalance.com",
  "zappos.com",
  "dsw.com",
  "footlocker.com",
  "dickssportinggoods.com",
  "lululemon.com",
  "hm.com",
  "zara.com",
  "abercrombie.com",
  "ae.com",
  "levi.com",
  "nordstromrack.com",
  "saksfifthavenue.com",
  "bloomingdales.com",
  "ssense.com",
  "backcountry.com",
  "thenorthface.com",
  "columbia.com",
  "carhartt.com",
  "allbirds.com",
  "warbyparker.com",
  "ulta.com",
  "sephora.com",
];

const KNOWN = new Set(KNOWN_RETAILERS);

/** True when host is a known retailer or a subdomain of one. */
export function isKnownRetailer(host: string | null) {
  if (!host) return false;
  const parts = host.toLowerCase().split(".");
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (KNOWN.has(parts.slice(i).join("."))) return true;
  }
  return false;
}

/** Auction and bidding sites: listed amounts are bids, not prices. */
export const AUCTION_DOMAINS: ReadonlyArray<string> = [
  "liveauctioneers.com",
  "invaluable.com",
  "hibid.com",
  "auctionzip.com",
  "bidsquare.com",
  "proxibid.com",
  "catawiki.com",
  "shopgoodwill.com",
  "govdeals.com",
  "propertyroom.com",
  "bidspotter.com",
  "ctbids.com",
];

export function isAuctionSite(host: string | null) {
  if (!host) return false;
  return AUCTION_DOMAINS.some(
    (domain) => host === domain || host.endsWith(`.${domain}`),
  );
}

/** Brands commonly counterfeited; only accepted from trusted sellers. */
export const COUNTERFEIT_PRONE_BRANDS: ReadonlyArray<string> = [
  "louis vuitton",
  "gucci",
  "prada",
  "chanel",
  "hermes",
  "hermès",
  "dior",
  "fendi",
  "balenciaga",
  "saint laurent",
  "yves saint laurent",
  "bottega veneta",
  "celine",
  "loewe",
  "burberry",
  "moncler",
  "canada goose",
  "thom browne",
  "loro piana",
  "brunello cucinelli",
  "rolex",
  "cartier",
  "omega",
  "tiffany",
  "off-white",
  "golden goose",
  "christian louboutin",
  "versace",
  "valentino",
  "givenchy",
  "miu miu",
  "stone island",
  "arc'teryx",
  "ugg",
  "dyson",
];

/** Generic-use two-letter TLDs that don't indicate a country. */
export const GENERIC_CC_TLDS = new Set([
  "co",
  "io",
  "ai",
  "me",
  "tv",
  "ly",
  "gg",
  "us",
]);

/** TLDs disproportionately used by throwaway storefronts. */
export const RISKY_TLDS = new Set([
  "shop",
  "store",
  "online",
  "site",
  "xyz",
  "top",
  "click",
  "buzz",
  "live",
  "icu",
  "cfd",
  "sbs",
  "bond",
  "monster",
  "rest",
  "fun",
  "vip",
]);
