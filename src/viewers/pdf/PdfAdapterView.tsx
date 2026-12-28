import { useCurrentAdapter } from "../AdapterContext";
import PdfViewer from "./PdfViewer";
import PageGridView from "./pageops/PageGridView";
import { usePageOps } from "./pageops/pageOpsModel";

/** PDF tab view: swaps the reading canvas for the page-management grid without remounting the adapter. */
export default function PdfAdapterView({ tabId }: { tabId: string }) {
  const adapter = useCurrentAdapter();
  const pageOps = usePageOps(tabId);
  if (pageOps.active) return <PageGridView tabId={tabId} adapter={adapter} />;
  return <PdfViewer tabId={tabId} />;
}