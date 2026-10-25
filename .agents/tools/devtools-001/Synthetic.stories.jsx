import React, { useRef, useState } from "react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { createColumnHelper, tableFeatures, useTable } from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
const data = Array.from({ length: 10000 }, (_, i) => ({
  id: `synthetic-${i}`,
  label: `Synthetic trade ${i}`,
}));
const features = tableFeatures({});
const helper = createColumnHelper();
const columns = helper.columns([
  helper.accessor("id", { header: "Fixture ID" }),
  helper.accessor("label", { header: "Synthetic history" }),
]);
function TableFixture() {
  const table = useTable({ features, columns, data: data.slice(0, 5), getRowId: (r) => r.id });
  return (
    <table aria-label="Synthetic Admin table">
      <thead>
        {table.getHeaderGroups().map((g) => (
          <tr key={g.id}>
            {g.headers.map((h) => (
              <th key={h.id}>
                <table.FlexRender header={h} />
              </th>
            ))}
          </tr>
        ))}
      </thead>
      <tbody>
        {table.getRowModel().rows.map((r) => (
          <tr key={r.id}>
            {r.getAllCells().map((c) => (
              <td key={c.id}>
                <table.FlexRender cell={c} />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
function VirtualFixture() {
  const ref = useRef(null);
  const v = useVirtualizer({
    count: data.length,
    getScrollElement: () => ref.current,
    estimateSize: () => 32,
    getItemKey: (i) => data[i].id,
    overscan: 5,
  });
  return (
    <>
      <h1>Synthetic history: 10000 rows</h1>
      <div
        ref={ref}
        role="region"
        aria-label="Scrollable synthetic history"
        tabIndex={0}
        style={{ height: 320, overflow: "auto" }}
      >
        <div
          role="list"
          aria-label="Synthetic trades"
          style={{ height: v.getTotalSize(), position: "relative" }}
        >
          {v.getVirtualItems().map((item) => (
            <div
              role="listitem"
              aria-posinset={item.index + 1}
              aria-setsize={data.length}
              key={item.key}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                height: 32,
                transform: `translateY(${item.start}px)`,
              }}
            >
              {data[item.index].label}
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
function Summary() {
  const [fail, setFail] = useState(false);
  const q = useQuery({
    queryKey: ["synthetic-summary", fail],
    queryFn: async () => {
      await new Promise((r) => setTimeout(r, 1500));
      if (fail) throw Error("synthetic unavailable");
      return "Synthetic read-only summary";
    },
    retry: false,
    staleTime: 1000,
  });
  return (
    <>
      <h1>Query fixture</h1>
      <button onClick={() => setFail((x) => !x)}>Toggle failure</button>
      <button onClick={() => q.refetch()}>Refresh</button>
      <div role="status">
        {q.isPending ? "Loading" : q.isError ? "Error: synthetic unavailable" : q.data}
      </div>
    </>
  );
}
function QueryFixture() {
  const [client] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={client}>
      <Summary />
    </QueryClientProvider>
  );
}
export default { title: "Prop Venturas/Synthetic" };
export const AdminTable = { render: () => <TableFixture /> };
export const VirtualHistory = { render: () => <VirtualFixture /> };
export const ReadSummary = { render: () => <QueryFixture /> };
