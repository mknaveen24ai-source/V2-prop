import { ArrowUpRightIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { ThemeToggle } from "@propfirm/ui/theme-toggle";
import { Brand } from "./brand";
import { ContentContainer } from "./content-container";

export function PublicHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-border bg-background">
      <ContentContainer className="flex h-16 items-center justify-between gap-4">
        <Brand />
        <nav aria-label="Public navigation" className="hidden items-center gap-1 md:flex">
          <Button asChild variant="ghost">
            <a href="#foundation">Foundation</a>
          </Button>
          <Button asChild variant="ghost">
            <Link to="/app">Trader shell</Link>
          </Button>
        </nav>
        <div className="flex items-center gap-1">
          <ThemeToggle />
          <Button asChild variant="outline" className="hidden sm:inline-flex">
            <Link to="/app">
              Preview shell
              <ArrowUpRightIcon data-icon="inline-end" aria-hidden="true" />
            </Link>
          </Button>
        </div>
      </ContentContainer>
    </header>
  );
}
