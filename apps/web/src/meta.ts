import { useEffect } from "react";

/// Keep the document title and description in step with the page.
///
/// For a listing, the server already rewrites these tags into the page shell
/// before sending it, which is what a crawler reads. This hook is for the
/// person: it keeps the browser tab, the history entry and a bookmark
/// meaningful while they move around a single-page application.
export function usePageMeta({
  title,
  description,
  noindex = false,
}: {
  title: string;
  description?: string;
  noindex?: boolean;
}) {
  useEffect(() => {
    const previousTitle = document.title;
    document.title = title;

    const setTag = (selector: string, create: () => HTMLMetaElement) => {
      let tag = document.head.querySelector<HTMLMetaElement>(selector);
      if (!tag) {
        tag = create();
        document.head.appendChild(tag);
      }
      return tag;
    };

    let previousDescription: string | null = null;
    if (description) {
      const tag = setTag('meta[name="description"]', () => {
        const created = document.createElement("meta");
        created.name = "description";
        return created;
      });
      previousDescription = tag.content;
      tag.content = description;
    }

    // A private page says so to any crawler that does run JavaScript, which
    // backs up the server's own robots rules rather than replacing them.
    let robots: HTMLMetaElement | null = null;
    if (noindex) {
      robots = setTag('meta[name="robots"]', () => {
        const created = document.createElement("meta");
        created.name = "robots";
        return created;
      });
      robots.content = "noindex,nofollow";
    }

    return () => {
      document.title = previousTitle;
      if (description && previousDescription !== null) {
        const tag = document.head.querySelector<HTMLMetaElement>(
          'meta[name="description"]',
        );
        if (tag) tag.content = previousDescription;
      }
      if (robots) robots.remove();
    };
  }, [title, description, noindex]);
}
