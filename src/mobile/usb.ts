import { asArray, didlToNodes, parser, text } from "../main/media/didl";
import type { MediaNode } from "@shared/model";

export interface UsbLibrary {
  udn: string;
  name: string;
  controlUrl: string;
}

const SERVICE = "urn:schemas-upnp-org:service:ContentDirectory:1";
const PAGE_SIZE = 500;
const xmlEscape = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

interface UpnpDevice {
  udn?: string;
  name?: string;
  model?: string;
  description_url?: string;
}

interface UpnpDescription {
  root?: {
    device?: {
      serviceList?: { service?: Array<Record<string, unknown>> | Record<string, unknown> };
    };
  };
}

interface UpnpDirectoryResponse {
  Envelope?: {
    Body?: {
      BrowseResponse?: {
        Result?: unknown;
        NumberReturned?: number;
        TotalMatches?: number;
      };
      GetSearchCapabilitiesResponse?: { SearchCaps?: unknown };
    };
  };
}

async function findControlUrl(descriptionUrl: string): Promise<string | null> {
  const response = await fetch(descriptionUrl, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) return null;
  const description = parser.parse(await response.text()) as UpnpDescription;
  const services = asArray(description.root?.device?.serviceList?.service);
  const directory = services.find((service) =>
    String(service.serviceType ?? "").includes("ContentDirectory"),
  );
  const control = directory ? text(directory.controlURL) : null;
  return control ? new URL(control, descriptionUrl).toString() : null;
}

async function soap(
  controlUrl: string,
  action: string,
  body: string,
): Promise<UpnpDirectoryResponse> {
  const response = await fetch(controlUrl, {
    method: "POST",
    headers: {
      "Content-Type": 'text/xml; charset="utf-8"',
      SOAPAction: `"${SERVICE}#${action}"`,
    },
    body,
    signal: AbortSignal.timeout(15000),
  });
  const raw = await response.text();
  if (!response.ok) throw new Error(`USB library returned HTTP ${response.status}`);
  return parser.parse(raw) as UpnpDirectoryResponse;
}

const getSearchCaps = async (controlUrl: string): Promise<string> => {
  try {
    const doc = await soap(
      controlUrl,
      "GetSearchCapabilities",
      `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/" xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:GetSearchCapabilities xmlns:u="${SERVICE}"></u:GetSearchCapabilities></s:Body></s:Envelope>`,
    );
    return text(doc.Envelope?.Body?.GetSearchCapabilitiesResponse?.SearchCaps)?.trim() ?? "";
  } catch {
    return "";
  }
};

export async function findUsbLibrary(host: string): Promise<UsbLibrary | null> {
  const response = await fetch(`http://${host}/smoip/system/upnp`, {
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Streamer library list returned HTTP ${response.status}`);
  const body = (await response.json()) as { data?: { devices?: UpnpDevice[] } };
  const deviceHost = host.replace(/:\d+$/, "");
  for (const device of body.data?.devices ?? []) {
    if (!device.udn || !device.description_url) continue;
    let description: URL;
    try {
      description = new URL(device.description_url);
    } catch {
      continue;
    }
    if (description.hostname !== deviceHost.split(":")[0]) continue;
    const controlUrl = await findControlUrl(device.description_url);
    if (!controlUrl || (await getSearchCaps(controlUrl)) !== "") continue;
    return {
      udn: device.udn,
      name: device.name ?? device.model ?? "AXN10 USB library",
      controlUrl,
    };
  }
  return null;
}

async function browsePage(library: UsbLibrary, objectId: string, start: number) {
  const envelope = `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/" xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:Browse xmlns:u="${SERVICE}"><ObjectID>${xmlEscape(objectId)}</ObjectID><BrowseFlag>BrowseDirectChildren</BrowseFlag><Filter>*</Filter><StartingIndex>${start}</StartingIndex><RequestedCount>${PAGE_SIZE}</RequestedCount><SortCriteria></SortCriteria></u:Browse></s:Body></s:Envelope>`;
  const doc = await soap(library.controlUrl, "Browse", envelope);
  const answer = doc.Envelope?.Body?.BrowseResponse;
  const didl = text(answer?.Result);
  if (didl == null) throw new Error("The USB library returned an unreadable listing");
  return {
    nodes: didlToNodes(didl),
    total: Number(answer?.TotalMatches ?? 0),
  };
}

export async function browseUsb(library: UsbLibrary, objectId: string): Promise<MediaNode[]> {
  const first = await browsePage(library, objectId, 0);
  const nodes = [...first.nodes];
  while (nodes.length < first.total) {
    const page = await browsePage(library, objectId, nodes.length);
    if (page.nodes.length === 0) break;
    nodes.push(...page.nodes);
  }
  return nodes.map((node) => ({
    ...node,
    artUrl: node.artUrl ? new URL(node.artUrl, library.controlUrl).toString() : null,
    ...(node.resourceUrl
      ? { resourceUrl: new URL(node.resourceUrl, library.controlUrl).toString() }
      : {}),
  }));
}

async function browseMetadata(library: UsbLibrary, objectId: string): Promise<string> {
  const envelope = `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/" xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:Browse xmlns:u="${SERVICE}"><ObjectID>${xmlEscape(objectId)}</ObjectID><BrowseFlag>BrowseMetadata</BrowseFlag><Filter>*</Filter><StartingIndex>0</StartingIndex><RequestedCount>1</RequestedCount><SortCriteria></SortCriteria></u:Browse></s:Body></s:Envelope>`;
  const doc = await soap(library.controlUrl, "Browse", envelope);
  const didl = text(doc.Envelope?.Body?.BrowseResponse?.Result);
  if (!didl) throw new Error("The selected USB track could not be read");
  return didl;
}

export async function playUsbAlbum(
  host: string,
  library: UsbLibrary,
  albumId: string,
  firstTrackId: string,
): Promise<void> {
  const didl = await browseMetadata(library, albumId);
  const udn = library.udn.replace(/^uuid:/i, "");
  const query = `action=PLAY_FROM_HERE&didl=${encodeURIComponent(didl)}&server_udn=${encodeURIComponent(udn)}&play_from_id=${encodeURIComponent(firstTrackId)}`;
  const response = await fetch(`http://${host}/smoip/queue/add?${query}`, {
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`The streamer refused the USB album (HTTP ${response.status})`);
}

export async function playUsbTrack(
  host: string,
  library: UsbLibrary,
  objectId: string,
): Promise<void> {
  const didl = await browseMetadata(library, objectId);
  const udn = library.udn.replace(/^uuid:/i, "");
  const query = `action=REPLACE&didl=${encodeURIComponent(didl)}&server_udn=${encodeURIComponent(udn)}`;
  const response = await fetch(`http://${host}/smoip/queue/add?${query}`, {
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`The streamer refused the USB track (HTTP ${response.status})`);
}
