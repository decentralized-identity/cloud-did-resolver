/**
 * RFC 3986 syntax for the URL values of a DID document (DID Core 1.0 §5:
 * alsoKnownAs, service ids, service endpoints, verification method ids and
 * references), and the reference resolution DID Core §3.2.2 prescribes for
 * relative DID URLs.
 *
 * The grammar is RFC 3986 Appendix A, transcribed rule for rule:
 *
 *   URI           = scheme ":" hier-part [ "?" query ] [ "#" fragment ]
 *   hier-part     = "//" authority path-abempty / path-absolute
 *                 / path-rootless / path-empty
 *   relative-ref  = relative-part [ "?" query ] [ "#" fragment ]
 *   relative-part = "//" authority path-abempty / path-absolute
 *                 / path-noscheme / path-empty
 *
 * IPv4address is a subset of reg-name, so `host` is IP-literal / reg-name.
 * WHATWG URL parsing is not used: it repairs input (spaces, backslashes) that
 * RFC 3986 rejects.
 */

const UNRESERVED = "A-Za-z0-9\\-._~";
const SUB_DELIMS = "!$&'()*+,;=";
const PCT = "%[0-9A-Fa-f]{2}";
const PCHAR = `(?:[${UNRESERVED}${SUB_DELIMS}:@]|${PCT})`;
const SEGMENT = `${PCHAR}*`;
const SEGMENT_NZ = `${PCHAR}+`;
const SEGMENT_NZ_NC = `(?:[${UNRESERVED}${SUB_DELIMS}@]|${PCT})+`;
const QUERY_OR_FRAGMENT = `(?:${PCHAR}|[/?])*`;
const DEC_OCTET = "(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9][0-9]|[0-9])";
const IPV4 = `${DEC_OCTET}(?:\\.${DEC_OCTET}){3}`;
const H16 = "[0-9A-Fa-f]{1,4}";
const LS32 = `(?:${H16}:${H16}|${IPV4})`;
const IPV6 = `(?:${[
  `(?:${H16}:){6}${LS32}`,
  `::(?:${H16}:){5}${LS32}`,
  `(?:${H16})?::(?:${H16}:){4}${LS32}`,
  `(?:(?:${H16}:){0,1}${H16})?::(?:${H16}:){3}${LS32}`,
  `(?:(?:${H16}:){0,2}${H16})?::(?:${H16}:){2}${LS32}`,
  `(?:(?:${H16}:){0,3}${H16})?::${H16}:${LS32}`,
  `(?:(?:${H16}:){0,4}${H16})?::${LS32}`,
  `(?:(?:${H16}:){0,5}${H16})?::${H16}`,
  `(?:(?:${H16}:){0,6}${H16})?::`,
].join("|")})`;
const IPVFUTURE = `v[0-9A-Fa-f]+\\.[${UNRESERVED}${SUB_DELIMS}:]+`;
const HOST = `(?:\\[(?:${IPV6}|${IPVFUTURE})\\]|(?:[${UNRESERVED}${SUB_DELIMS}]|${PCT})*)`;
const USERINFO = `(?:[${UNRESERVED}${SUB_DELIMS}:]|${PCT})*`;
const AUTHORITY = `(?:${USERINFO}@)?${HOST}(?::[0-9]*)?`;
const PATH_ABEMPTY = `(?:/${SEGMENT})*`;
const PATH_ABSOLUTE = `/(?:${SEGMENT_NZ}(?:/${SEGMENT})*)?`;
const PATH_ROOTLESS = `${SEGMENT_NZ}(?:/${SEGMENT})*`;
const PATH_NOSCHEME = `${SEGMENT_NZ_NC}(?:/${SEGMENT})*`;
const SCHEME = "[A-Za-z][A-Za-z0-9+\\-.]*";
const TAIL = `(?:\\?${QUERY_OR_FRAGMENT})?(?:#${QUERY_OR_FRAGMENT})?`;

const URI = new RegExp(
  `^${SCHEME}:(?://${AUTHORITY}${PATH_ABEMPTY}|${PATH_ABSOLUTE}|${PATH_ROOTLESS}|)${TAIL}$`,
);
const RELATIVE_REF = new RegExp(
  `^(?://${AUTHORITY}${PATH_ABEMPTY}|${PATH_ABSOLUTE}|${PATH_NOSCHEME}|)${TAIL}$`,
);
const HAS_SCHEME = new RegExp(`^${SCHEME}:`);

/** True when `value` is a URI per RFC 3986 §3 (the `URI` rule: absolute, with a scheme). */
export function isUri(value: string): boolean {
  return URI.test(value);
}

/** RFC 3986 §5.2.4. */
function removeDotSegments(path: string): string {
  let input = path;
  const output: string[] = [];
  while (input.length > 0) {
    if (input.startsWith("../")) input = input.slice(3);
    else if (input.startsWith("./")) input = input.slice(2);
    else if (input.startsWith("/./")) input = input.slice(2);
    else if (input === "/.") input = "/";
    else if (input.startsWith("/../")) {
      input = input.slice(3);
      output.pop();
    } else if (input === "/..") {
      input = "/";
      output.pop();
    } else if (input === "." || input === "..") input = "";
    else {
      const segment = /^\/?[^/]*/.exec(input)![0];
      output.push(segment);
      input = input.slice(segment.length);
    }
  }
  return output.join("");
}

/**
 * A URL value of a DID document made absolute (DID Core §3.2.2): a value with
 * a scheme is returned as it is; a relative reference is resolved against the
 * DID by RFC 3986 §5.2, with `did` as the scheme and the method name and
 * method-specific id as the authority, as §3.2.2 prescribes. Null when the
 * value is neither a URI nor a relative reference.
 */
export function resolveAgainstDid(value: string, did: string): string | null {
  if (HAS_SCHEME.test(value)) return isUri(value) ? value : null;
  if (!RELATIVE_REF.test(value)) return null;
  // A network-path reference ("//…") replaces the authority: `did://…`,
  // which is not a DID URL and fails the caller's own check.
  if (value.startsWith("//")) return `did:${value}`;
  const hash = value.indexOf("#");
  const beforeFragment = hash === -1 ? value : value.slice(0, hash);
  const fragment = hash === -1 ? "" : value.slice(hash);
  const question = beforeFragment.indexOf("?");
  const path =
    question === -1 ? beforeFragment : beforeFragment.slice(0, question);
  const query = question === -1 ? "" : beforeFragment.slice(question);
  if (path === "") return `${did}${query}${fragment}`;
  // §5.2.2–5.2.3: the base has an authority and an empty path, so a
  // relative path merges as "/" + path.
  const merged = path.startsWith("/") ? path : `/${path}`;
  return `${did}${removeDotSegments(merged)}${query}${fragment}`;
}
