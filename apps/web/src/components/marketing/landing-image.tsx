import type { ImgHTMLAttributes } from "react";

type ImageName = "hero" | "alpine" | "workspace" | "water" | "district" | "stairs";

const imageSources: Record<ImageName, readonly [string, string, string, string]> = {
  hero: [
    new URL("../../assets/landing/hero-640.webp", import.meta.url).href,
    new URL("../../assets/landing/hero-960.webp", import.meta.url).href,
    new URL("../../assets/landing/hero-1280.webp", import.meta.url).href,
    new URL("../../assets/landing/hero-1600.webp", import.meta.url).href,
  ],
  alpine: [
    new URL("../../assets/landing/alpine-640.webp", import.meta.url).href,
    new URL("../../assets/landing/alpine-960.webp", import.meta.url).href,
    new URL("../../assets/landing/alpine-1280.webp", import.meta.url).href,
    new URL("../../assets/landing/alpine-1600.webp", import.meta.url).href,
  ],
  workspace: [
    new URL("../../assets/landing/workspace-640.webp", import.meta.url).href,
    new URL("../../assets/landing/workspace-960.webp", import.meta.url).href,
    new URL("../../assets/landing/workspace-1280.webp", import.meta.url).href,
    new URL("../../assets/landing/workspace-1600.webp", import.meta.url).href,
  ],
  water: [
    new URL("../../assets/landing/water-640.webp", import.meta.url).href,
    new URL("../../assets/landing/water-960.webp", import.meta.url).href,
    new URL("../../assets/landing/water-1280.webp", import.meta.url).href,
    new URL("../../assets/landing/water-1600.webp", import.meta.url).href,
  ],
  district: [
    new URL("../../assets/landing/district-640.webp", import.meta.url).href,
    new URL("../../assets/landing/district-960.webp", import.meta.url).href,
    new URL("../../assets/landing/district-1280.webp", import.meta.url).href,
    new URL("../../assets/landing/district-1600.webp", import.meta.url).href,
  ],
  stairs: [
    new URL("../../assets/landing/stairs-640.webp", import.meta.url).href,
    new URL("../../assets/landing/stairs-960.webp", import.meta.url).href,
    new URL("../../assets/landing/stairs-1280.webp", import.meta.url).href,
    new URL("../../assets/landing/stairs-1600.webp", import.meta.url).href,
  ],
};

interface LandingImageProps extends Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "srcSet"> {
  readonly name: ImageName;
  readonly alt: string;
}

export function LandingImage({ name, alt, sizes, ...props }: LandingImageProps) {
  const sources = imageSources[name];
  return (
    <img
      src={sources[2]}
      srcSet={`${sources[0]} 640w, ${sources[1]} 960w, ${sources[2]} 1280w, ${sources[3]} 1600w`}
      sizes={sizes ?? "(max-width: 767px) 100vw, 50vw"}
      width={1672}
      height={941}
      alt={alt}
      loading="lazy"
      decoding="async"
      {...props}
    />
  );
}
