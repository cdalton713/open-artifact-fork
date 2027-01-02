/** The parts of `navigator` that name the system. */
export interface NavigatorLike {
  readonly userAgent: string;
  readonly userAgentData?: { readonly platform?: string };
}

export function onAndroid({ userAgent, userAgentData }: NavigatorLike): boolean {
  return /android/i.test(`${userAgentData?.platform ?? ''} ${userAgent}`);
}
