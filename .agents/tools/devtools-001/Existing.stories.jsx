import React from "react";
import { Button } from "../../../packages/ui/src/components/button.tsx";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "../../../packages/ui/src/components/dialog.tsx";
export default { title: "Prop Venturas/Existing", parameters: { layout: "centered" } };
export const ExistingButton = { render: () => <Button>Existing Prop Venturas button</Button> };
export const ExistingDialog = {
  render: () => (
    <Dialog>
      <DialogTrigger asChild>
        <Button>Open synthetic dialog</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Synthetic tooling fixture</DialogTitle>
        <DialogDescription>Task owned example with no customer data.</DialogDescription>
      </DialogContent>
    </Dialog>
  ),
};
