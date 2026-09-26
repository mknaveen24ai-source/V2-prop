import { useCallback, useState, type FormEvent } from "react";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { Checkbox } from "@propfirm/ui/components/checkbox";
import { Input } from "@propfirm/ui/components/input";
import { DateValue, Notice, ResourcePanel, Status } from "../components/ui";
import { errorMessage, useResource } from "../hooks/use-resource";
import {
  adminLifecycleAction,
  adminPermissions,
  changeManagedAdminAccess,
  createManagedAdmin,
  managedAdmins,
  reauthenticateAdmin,
  type AdminPermission,
  type ManagedAdmin,
} from "../lib/governance-api";

function PermissionChecks({
  value,
  onChange,
  disabled = false,
}: {
  value: AdminPermission[];
  onChange: (value: AdminPermission[]) => void;
  disabled?: boolean;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-3">
      {adminPermissions.map((permission) => (
        <label
          key={permission}
          className="flex min-h-11 items-center gap-2 rounded-md border border-border px-3 text-xs font-medium"
        >
          <Checkbox
            checked={value.includes(permission)}
            disabled={disabled}
            onCheckedChange={(checked) =>
              onChange(
                checked ? [...value, permission] : value.filter((item) => item !== permission),
              )
            }
          />
          {permission.replaceAll("_", " ")}
        </label>
      ))}
    </div>
  );
}

export function AdminUsersRoute() {
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const resource = useResource(
    useCallback((signal: AbortSignal) => managedAdmins(search, signal), [search]),
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [actionReason, setActionReason] = useState("");
  const [create, setCreate] = useState({
    email: "",
    displayName: "",
    role: "ADMIN" as "ADMIN" | "SUPER_ADMIN",
    permissions: ["TRADER_360_READ"] as AdminPermission[],
    reason: "",
  });
  const [editing, setEditing] = useState<ManagedAdmin | null>(null);

  async function proof() {
    if (password.length < 1 || !/^\d{6}$/.test(totp))
      throw new Error("Enter your current password and six-digit authenticator code.");
    return reauthenticateAdmin("ADMIN_IDENTITY_MANAGEMENT", password, totp);
  }
  function finish(message: string) {
    setNotice(message);
    setFailure(null);
    setPassword("");
    setTotp("");
    setActionReason("");
    resource.reload();
  }
  async function run(action: () => Promise<unknown>, message: string) {
    if (pending) return;
    setPending(true);
    setFailure(null);
    setNotice(null);
    try {
      await action();
      finish(message);
    } catch (error) {
      setFailure(errorMessage(error));
      setPassword("");
      setTotp("");
    } finally {
      setPending(false);
    }
  }
  function submitCreate(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const reauthProof = await proof();
      await createManagedAdmin(
        { ...create, permissions: create.role === "SUPER_ADMIN" ? [] : create.permissions },
        reauthProof,
      );
      setCreate({
        email: "",
        displayName: "",
        role: "ADMIN",
        permissions: ["TRADER_360_READ"],
        reason: "",
      });
    }, "Admin invitation created and queued for email delivery.");
  }
  async function lifecycle(admin: ManagedAdmin, action: "disable" | "enable" | "revoke-sessions") {
    if (actionReason.trim().length < 3) {
      setFailure("Enter an action reason of at least three characters.");
      return;
    }
    await run(
      async () => {
        const reauthProof = await proof();
        await adminLifecycleAction(admin.id, action, actionReason.trim(), reauthProof);
      },
      action === "revoke-sessions"
        ? `All sessions revoked for ${admin.displayName}.`
        : `${admin.displayName} ${action === "disable" ? "disabled" : "enabled"}.`,
    );
  }
  async function saveAccess() {
    if (editing === null || actionReason.trim().length < 3) {
      setFailure("Select an Admin and enter an action reason.");
      return;
    }
    await run(async () => {
      const reauthProof = await proof();
      await changeManagedAdminAccess(
        editing.id,
        {
          role: editing.role,
          permissions: editing.role === "SUPER_ADMIN" ? [] : editing.permissions,
          reason: actionReason.trim(),
        },
        reauthProof,
      );
      setEditing(null);
    }, "Admin role and permissions updated; existing sessions were revoked.");
  }

  return (
    <>
      <header>
        <p className="text-sm font-medium text-foreground-secondary">Identity governance</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">Admin users</h1>
        <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
          Invite administrators, constrain scoped access, inspect security state, and revoke
          sessions. Every mutation requires fresh password and TOTP verification.
        </p>
      </header>
      {notice && (
        <Notice title="Admin access updated" variant="success">
          {notice}
        </Notice>
      )}
      {failure && (
        <Notice title="Admin action failed" variant="destructive">
          {failure}
        </Notice>
      )}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h2>Create Admin invitation</h2>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={submitCreate} className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-sm font-medium">
                  Display name
                  <Input
                    aria-label="New Admin display name"
                    value={create.displayName}
                    onChange={(event) =>
                      setCreate((current) => ({ ...current, displayName: event.target.value }))
                    }
                    required
                  />
                </label>
                <label className="space-y-1 text-sm font-medium">
                  Email
                  <Input
                    aria-label="New Admin email"
                    type="email"
                    value={create.email}
                    onChange={(event) =>
                      setCreate((current) => ({ ...current, email: event.target.value }))
                    }
                    required
                  />
                </label>
                <label className="space-y-1 text-sm font-medium">
                  Role
                  <select
                    aria-label="New Admin role"
                    className="admin-select"
                    value={create.role}
                    onChange={(event) =>
                      setCreate((current) => ({
                        ...current,
                        role: event.target.value as "ADMIN" | "SUPER_ADMIN",
                      }))
                    }
                  >
                    <option value="ADMIN">Admin</option>
                    <option value="SUPER_ADMIN">Super Admin</option>
                  </select>
                </label>
                <label className="space-y-1 text-sm font-medium">
                  Creation reason
                  <Input
                    aria-label="Admin creation reason"
                    value={create.reason}
                    onChange={(event) =>
                      setCreate((current) => ({ ...current, reason: event.target.value }))
                    }
                    minLength={3}
                    required
                  />
                </label>
              </div>
              <PermissionChecks
                value={create.permissions}
                onChange={(permissions) => setCreate((current) => ({ ...current, permissions }))}
                disabled={create.role === "SUPER_ADMIN"}
              />
              <Button type="submit" disabled={pending}>
                {pending ? "Authorizing…" : "Create invitation"}
              </Button>
            </form>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h2>Fresh authorization</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-xs text-muted-foreground">
              Used once for the next privileged action and then cleared.
            </p>
            <label className="space-y-1 text-sm font-medium">
              Current password
              <Input
                aria-label="Current Admin password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            <label className="space-y-1 text-sm font-medium">
              Authenticator code
              <Input
                aria-label="Current Admin authenticator code"
                inputMode="numeric"
                maxLength={6}
                value={totp}
                onChange={(event) => setTotp(event.target.value)}
              />
            </label>
            <label className="space-y-1 text-sm font-medium">
              Action reason
              <Input
                aria-label="Admin action reason"
                value={actionReason}
                onChange={(event) => setActionReason(event.target.value)}
                placeholder="Required for row actions"
              />
            </label>
          </CardContent>
        </Card>
      </div>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setSearch(query.trim());
        }}
      >
        <Input
          className="max-w-md"
          aria-label="Search Admin users"
          placeholder="Search by name or email"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <Button type="submit" variant="outline">
          Search
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            setQuery("");
            setSearch("");
          }}
        >
          Clear
        </Button>
      </form>
      {editing && (
        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h2>Manage access · {editing.displayName}</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <label className="block max-w-xs space-y-1 text-sm font-medium">
              Role
              <select
                className="admin-select"
                value={editing.role}
                onChange={(event) =>
                  setEditing(
                    (current) =>
                      current && {
                        ...current,
                        role: event.target.value as "ADMIN" | "SUPER_ADMIN",
                      },
                  )
                }
              >
                <option value="ADMIN">Admin</option>
                <option value="SUPER_ADMIN">Super Admin</option>
              </select>
            </label>
            <PermissionChecks
              value={editing.permissions}
              onChange={(permissions) =>
                setEditing((current) => current && { ...current, permissions })
              }
              disabled={editing.role === "SUPER_ADMIN"}
            />
            <div className="flex gap-2">
              <Button onClick={() => void saveAccess()} disabled={pending}>
                Save access
              </Button>
              <Button variant="outline" onClick={() => setEditing(null)} disabled={pending}>
                Cancel
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        {resource.data?.items.length ? (
          <div className="admin-table-wrap rounded-lg border border-border bg-card">
            <table className="admin-table min-w-[72rem]">
              <thead>
                <tr>
                  <th>Admin</th>
                  <th>Role / status</th>
                  <th>Permissions</th>
                  <th>Security</th>
                  <th>Updated</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {resource.data.items.map((admin) => (
                  <tr key={admin.id}>
                    <td>
                      <div className="font-medium">{admin.displayName}</div>
                      <div className="text-xs text-muted-foreground">{admin.email}</div>
                      <div className="admin-break mt-1 font-mono text-[11px] text-muted-foreground">
                        {admin.id}
                      </div>
                    </td>
                    <td className="space-y-2">
                      <Status value={admin.role} /> <Status value={admin.status} />
                    </td>
                    <td className="max-w-sm text-xs">
                      {admin.role === "SUPER_ADMIN"
                        ? "All permissions through role"
                        : admin.permissions.map((item) => item.replaceAll("_", " ")).join(", ") ||
                          "No scoped permissions"}
                    </td>
                    <td>
                      <Status value={admin.twoFactorEnabled ? "2FA_ENABLED" : "2FA_PENDING"} />
                      <div className="mt-2 text-xs text-muted-foreground">
                        Token v{admin.tokenVersion}
                      </div>
                    </td>
                    <td className="whitespace-nowrap text-xs">
                      <DateValue value={admin.updatedAt} />
                    </td>
                    <td>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            setEditing({ ...admin, permissions: [...admin.permissions] })
                          }
                        >
                          Access
                        </Button>
                        {admin.status === "ACTIVE" ? (
                          <Button
                            size="sm"
                            variant="destructive"
                            disabled={pending}
                            onClick={() => void lifecycle(admin, "disable")}
                          >
                            Disable
                          </Button>
                        ) : admin.status === "SUSPENDED" ? (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={pending}
                            onClick={() => void lifecycle(admin, "enable")}
                          >
                            Enable
                          </Button>
                        ) : null}
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={pending}
                          onClick={() => void lifecycle(admin, "revoke-sessions")}
                        >
                          Revoke sessions
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
            No Admin identities match this search.
          </p>
        )}
      </ResourcePanel>
    </>
  );
}
