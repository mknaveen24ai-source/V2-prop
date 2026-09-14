import { useEffect } from "react";

export function useDocumentMeta(title: string, description: string): void {
  useEffect(() => {
    const previousTitle = document.title;
    const descriptionMeta = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    const previousDescription = descriptionMeta?.content;

    document.title = title;
    descriptionMeta?.setAttribute("content", description);

    return () => {
      document.title = previousTitle;
      if (previousDescription !== undefined) {
        descriptionMeta?.setAttribute("content", previousDescription);
      }
    };
  }, [description, title]);
}
