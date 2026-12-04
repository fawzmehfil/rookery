import { AccountEditor } from "@/features/hosted-variants/account-editor";

export default async function AccountDraftPage({ params }: PageProps<"/editor/drafts/[id]">) {
  const { id } = await params;
  return <AccountEditor id={id} />;
}
