import type { Metadata } from "next";

import { readListSize } from "@/lib/follow-list";
import { settings } from "@/lib/i18n/messages/settings";
import { getT } from "@/lib/i18n/server";

import { FriendFollowList } from "../follow-list";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT(settings))("followingPageTitle") };
}

export default async function FriendFollowingPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ n?: string }> }) {
  const { id } = await params;
  const size = readListSize((await searchParams).n);
  return <FriendFollowList id={id} kind="following" size={size} />;
}
