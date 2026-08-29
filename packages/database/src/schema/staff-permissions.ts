export interface StaffPermissionEntity {
  readonly id: string;
  readonly roleId: string;
  readonly permission: string;
  readonly createdAt: Date;
}
