/** Full page loads. Unlike the router's, they drop everything held in memory. */
export const replacePage = (path: string) => window.location.replace(path);
export const reloadPage = () => window.location.reload();
