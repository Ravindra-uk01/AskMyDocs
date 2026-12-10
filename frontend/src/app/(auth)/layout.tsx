import Link from "next/link";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-8 bg-zinc-50 px-4 py-12 dark:bg-black">
      <Link href="/" className="text-lg font-semibold tracking-tight">
        AskMyDocs
      </Link>
      {children}
    </div>
  );
}
