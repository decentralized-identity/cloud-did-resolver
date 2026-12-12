export const DID_JSON = "application/did+json";
export const DID_LD_JSON = "application/did+ld+json";
export const DID_CORE_CONTEXT = "https://www.w3.org/ns/did/v1";
export function applyRepresentation(result, accept) {
    if (accept === undefined ||
        result.didResolutionMetadata.error !== undefined ||
        result.didDocument === null) {
        return result;
    }
    if (typeof accept !== "string")
        return unsupported(result);
    const wanted = accept.split(";")[0].trim().toLowerCase();
    const document = result.didDocument;
    if (wanted === DID_JSON) {
        const plain = { ...document };
        delete plain["@context"];
        return {
            ...result,
            didDocument: plain,
            didResolutionMetadata: {
                ...result.didResolutionMetadata,
                contentType: DID_JSON,
            },
        };
    }
    if (wanted === DID_LD_JSON) {
        const linked = document["@context"] === undefined
            ? { "@context": DID_CORE_CONTEXT, ...document }
            : document;
        return {
            ...result,
            didDocument: linked,
            didResolutionMetadata: {
                ...result.didResolutionMetadata,
                contentType: DID_LD_JSON,
            },
        };
    }
    return unsupported(result);
}
function unsupported(result) {
    const metadata = { ...result.didResolutionMetadata };
    delete metadata.contentType;
    return {
        didResolutionMetadata: { ...metadata, error: "representationNotSupported" },
        didDocument: null,
        // DID Resolution: an unsuccessful resolution carries no document metadata.
        didDocumentMetadata: {},
    };
}
//# sourceMappingURL=representation.js.map