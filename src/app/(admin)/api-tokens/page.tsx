import { KeyRoundIcon } from "lucide-react";
import { PageHeader } from "@/components/app/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Item, ItemActions, ItemContent, ItemGroup, ItemTitle } from "@/components/ui/item";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { config } from "@/lib/config";
import type { ApiToken } from "@/lib/db/schema";
import { timeAgo } from "@/lib/format";
import { listApiTokens } from "@/lib/inventory/service";
import { requireAdmin } from "@/lib/session";
import { CreateTokenDialog, RevokeTokenButton } from "./tokens-client";

export const metadata = { title: "API tokens" };

/** API tokens (0.9.7): read-only tokens for the printer inventory API. Create (shown once) and revoke. */
export default async function ApiTokensPage() {
  await requireAdmin();
  const tokens = await listApiTokens();
  const publicUrl = config().PUBLIC_URL;
  return (
    <>
      <PageHeader title="API tokens" actions={<CreateTokenDialog />} />
      <div className="flex flex-col gap-4 p-4 md:gap-6 md:p-6">
        {tokens.length === 0 ? (
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <KeyRoundIcon />
              </EmptyMedia>
              <EmptyTitle>No API tokens</EmptyTitle>
              <EmptyDescription>Create a read-only token for an app that needs the printer inventory.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            {/* Phones: one card per token. */}
            <ItemGroup className="gap-3 md:hidden">
              {tokens.map((t) => {
                const x = tokenParts(t);
                return (
                  <Item key={t.id} variant="outline" className={t.revokedAt ? "items-start opacity-50" : "items-start"}>
                    <ItemContent className="min-w-0 gap-2">
                      <ItemTitle>{x.name}</ItemTitle>
                      <div className="text-xs text-muted-foreground">{x.created}</div>
                      <div className="text-xs text-muted-foreground">Last used {x.used}</div>
                      <div>{x.state}</div>
                    </ItemContent>
                    <ItemActions>{x.revoke}</ItemActions>
                  </Item>
                );
              })}
            </ItemGroup>
            <Card className="hidden py-0 md:flex">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-4">Token</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead>Last used</TableHead>
                    <TableHead>Scope</TableHead>
                    <TableHead className="w-10 pr-4" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {tokens.map((t) => {
                    const x = tokenParts(t);
                    return (
                      <TableRow key={t.id} className={t.revokedAt ? "opacity-50" : undefined}>
                        <TableCell className="pl-4">{x.name}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">{x.created}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">{x.used}</TableCell>
                        <TableCell>{x.state}</TableCell>
                        <TableCell className="pr-4">{x.revoke}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </Card>
          </>
        )}
        <Card>
          <CardHeader>
            <CardTitle>Printer inventory API</CardTitle>
            <CardDescription>
              Read-only. A token opens GET /api/v1/printers and /api/v1/printers/&#123;id&#125; and nothing else: no agent, admin, analytics or print job data.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 text-sm">
            <pre className="overflow-x-auto rounded-lg bg-muted p-3 text-xs md:p-4">{`curl -H "Authorization: Bearer <token>" "${publicUrl}/api/v1/printers?limit=100"`}</pre>
            <div className="text-muted-foreground">
              OpenAPI description: <code className="font-mono">{publicUrl}/api/v1/openapi.json</code>
            </div>
          </CardContent>
        </Card>
      </div>
    </>
  );
}

/** The pieces of one token's row, shared by the phone cards and the table. */
function tokenParts(t: ApiToken) {
  return {
    name: (
      <div className="min-w-0">
        <div className="font-medium">{t.name}</div>
        <div className="font-mono text-xs text-muted-foreground">{t.tokenPrefix}...</div>
        {t.description && <div className="max-w-md text-xs whitespace-normal text-muted-foreground">{t.description}</div>}
      </div>
    ),
    created: (
      <>
        {timeAgo(t.createdAt)} by {t.createdBy}
      </>
    ),
    used: (
      <>
        {timeAgo(t.lastUsedAt)}
        {t.lastUsedIp ? ` from ${t.lastUsedIp}` : ""}
      </>
    ),
    state: (
      <div className="flex flex-wrap gap-1">
        {t.scopes.map((s) => (
          <Badge key={s} variant="secondary">
            {s}
          </Badge>
        ))}
        {t.revokedAt && (
          <Badge variant="outline" title={t.revokedBy ? `Revoked by ${t.revokedBy}` : undefined}>
            Revoked {timeAgo(t.revokedAt)}
          </Badge>
        )}
      </div>
    ),
    revoke: !t.revokedAt ? <RevokeTokenButton id={t.id} name={t.name} /> : null,
  };
}
