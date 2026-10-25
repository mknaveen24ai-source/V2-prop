import { Link } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { ContentContainer } from "../components/content-container";
import { useDocumentMeta } from "../hooks/use-document-meta";

export function NotFoundRoute() {
  useDocumentMeta("Page Not Found — Prop Venturas", "The requested page could not be found.");

  return (
    <main className="grid min-h-screen place-items-center bg-background py-12">
      <ContentContainer>
        <Card className="mx-auto max-w-lg">
          <CardHeader>
            <CardTitle asChild>
              <h1>Page not found</h1>
            </CardTitle>
            <CardDescription>This foundation route does not exist.</CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild>
              <Link to="/">Return home</Link>
            </Button>
          </CardContent>
        </Card>
      </ContentContainer>
    </main>
  );
}
