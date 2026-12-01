const places = new Map<string, number>()

export const rememberScroll = (key: string, top: number) =>
  void places.set(key, top)

export const recallScroll = (key: string) => places.get(key) ?? 0

export const forgetScroll = (key: string) => void places.delete(key)

export const tabScrollKey = (view: unknown) => "tab:" + JSON.stringify(view)
