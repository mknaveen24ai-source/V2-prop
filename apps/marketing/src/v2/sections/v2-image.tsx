export type V2ImageName =
  "hero" | "desk" | "towers" | "screen" | "forex" | "indices" | "metals" | "skyline";

/** Founder-supplied photography (Unsplash licence), served as local 800/1600 WebP. */
export function V2Image({
  name,
  alt,
  width,
  height,
  sizes = "(max-width: 900px) 100vw, 50vw",
  priority = false,
  className,
}: {
  readonly name: V2ImageName;
  readonly alt: string;
  readonly width: number;
  readonly height: number;
  readonly sizes?: string;
  readonly priority?: boolean;
  readonly className?: string;
}) {
  return (
    <img
      className={className}
      src={`/v2/${name}-1600.webp`}
      srcSet={`/v2/${name}-800.webp 800w, /v2/${name}-1600.webp 1600w`}
      sizes={sizes}
      width={width}
      height={height}
      alt={alt}
      loading={priority ? "eager" : "lazy"}
      fetchPriority={priority ? "high" : "auto"}
      decoding="async"
    />
  );
}
