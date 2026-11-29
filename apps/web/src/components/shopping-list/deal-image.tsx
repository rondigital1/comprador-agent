"use client";

import { PackageIcon } from "lucide-react";
import { useState } from "react";

/**
 * Listing image shown as the source returned it (not proxied or stored, per
 * catalog terms). Falls back to an icon when the image can't load.
 */
export function DealImage({ src }: { src: string | null }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return (
      <span className="flex size-full items-center justify-center text-muted-foreground">
        <PackageIcon aria-hidden="true" className="size-5" />
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="size-full object-cover"
    />
  );
}
