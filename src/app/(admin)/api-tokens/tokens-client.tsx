"use client";

import { CheckIcon, CopyIcon, PlusIcon, TriangleAlertIcon } from "lucide-react";
import { useActionState, useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Textarea } from "@/components/ui/textarea";
import { createApiTokenAction, revokeApiTokenAction, type CreateApiTokenResult } from "../api-token-actions";

/** "New token" dialog: name and description, then the token, shown once with a copy button. */
export function CreateTokenDialog() {
  const [open, setOpen] = useState(false);
  // A new action state per opening, so a token shown once is gone when the dialog is closed.
  const [key, setKey] = useState(0);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setKey((k) => k + 1);
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm">
          <PlusIcon data-icon="inline-start" /> New token
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <CreateTokenForm key={key} />
      </DialogContent>
    </Dialog>
  );
}

function CreateTokenForm() {
  const [state, action, pending] = useActionState<CreateApiTokenResult | null, FormData>(createApiTokenAction, null);
  useEffect(() => {
    if (state && !state.ok) toast.error(state.error);
  }, [state]);
  if (state?.ok) return <NewToken token={state.token} name={state.name} />;
  return (
    <form action={action}>
      <DialogHeader>
        <DialogTitle>New API token</DialogTitle>
        <DialogDescription>
          A read-only token for another internal app. It can read the printer inventory (GET /api/v1/printers) and nothing else.
        </DialogDescription>
      </DialogHeader>
      <FieldGroup className="py-4">
        <Field>
          <FieldLabel htmlFor="token-name">Name</FieldLabel>
          <Input id="token-name" name="name" required maxLength={100} placeholder="Asset inventory" autoComplete="off" />
        </Field>
        <Field>
          <FieldLabel htmlFor="token-description">Description</FieldLabel>
          <Textarea id="token-description" name="description" rows={2} maxLength={500} placeholder="Who uses it, and for what" />
          <FieldDescription>Scope: inventory:read. Printers, their status and assignments; no print jobs or user names.</FieldDescription>
        </Field>
      </FieldGroup>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" disabled={pending}>
          {pending ? "Creating..." : "Create token"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function NewToken({ token, name }: { token: string; name: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
      toast.success("Token copied");
    } catch {
      toast.error("Could not copy: select the token and copy it yourself");
    }
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>Token for {name}</DialogTitle>
        <DialogDescription>Send it as &quot;Authorization: Bearer &lt;token&gt;&quot;.</DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-4 py-4">
        <Alert>
          <TriangleAlertIcon />
          <AlertTitle>Copy it now</AlertTitle>
          <AlertDescription>Spoolfree stores only a hash of the token. It is not shown again; if it is lost, revoke it and create a new one.</AlertDescription>
        </Alert>
        <InputGroup>
          <InputGroupInput readOnly value={token} aria-label="API token" className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
          <InputGroupAddon align="inline-end">
            <InputGroupButton onClick={copy} aria-label="Copy token">
              {copied ? <CheckIcon /> : <CopyIcon />}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      </div>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button">Done</Button>
        </DialogClose>
      </DialogFooter>
    </>
  );
}

export function RevokeTokenButton({ id, name }: { id: string; name: string }) {
  const [pending, start] = useTransition();
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" size="sm" disabled={pending}>
          Revoke
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Revoke {name}?</AlertDialogTitle>
          <AlertDialogDescription>The token stops working immediately. Apps that use it get 401 until they get a new token.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() =>
              start(async () => {
                const r = await revokeApiTokenAction(id);
                if (r.ok) toast.success(`Revoked ${name}`);
                else toast.error(r.error);
              })
            }
          >
            Revoke
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
