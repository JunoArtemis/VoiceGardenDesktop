package app.voicegarden.mobile;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * The sync pool folder (the one Syncthing-Fork shares), reached through Android's
 * folder picker. The person picks it once; the permission is kept across restarts.
 * Every call names the folder ("uri") and a "/"-separated path inside it ("path").
 * Used by src/local/native.ts → src/local/sync.ts.
 *
 * Only folders on the phone's own storage (or an SD card) are accepted: their
 * document ids are "<volume>:<path>", so a path inside the folder maps straight to
 * an id without walking the tree one folder at a time.
 */
@CapacitorPlugin(name = "PoolFolder")
public class PoolFolderPlugin extends Plugin {

    private static final String LOCAL_STORAGE = "com.android.externalstorage.documents";
    private static final String BINARY = "application/octet-stream";

    // ------------------------------------------------------------------ picking ---
    @PluginMethod
    public void pick(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION |
            Intent.FLAG_GRANT_WRITE_URI_PERMISSION |
            Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION |
            Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        );
        startActivityForResult(call, intent, "picked");
    }

    @ActivityCallback
    private void picked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        try {
            finishPick(call, result);
        } finally {
            call.release(getBridge());
        }
    }

    private void finishPick(PluginCall call, ActivityResult result) {
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) {
            JSObject r = new JSObject();
            r.put("cancelled", true);
            call.resolve(r);
            return;
        }
        Uri tree = data.getData();
        if (!LOCAL_STORAGE.equals(tree.getAuthority())) {
            call.reject("Pick a folder on this phone's storage (where Syncthing keeps it), not in a cloud or app location.");
            return;
        }
        try {
            getContext().getContentResolver().takePersistableUriPermission(
                tree,
                Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            );
        } catch (SecurityException e) {
            call.reject("Android didn't let Voice Garden keep access to that folder.");
            return;
        }
        JSObject r = new JSObject();
        r.put("uri", tree.toString());
        call.resolve(r);
    }

    /** Folders this app can still reach (picked earlier, permission kept). */
    @PluginMethod
    public void granted(PluginCall call) {
        JSArray list = new JSArray();
        for (android.content.UriPermission p : getContext().getContentResolver().getPersistedUriPermissions()) {
            if (p.isReadPermission() && p.isWritePermission()) list.put(p.getUri().toString());
        }
        JSObject r = new JSObject();
        r.put("uris", list);
        call.resolve(r);
    }

    // -------------------------------------------------------------------- paths ---
    private Uri tree(PluginCall call) {
        String u = call.getString("uri");
        if (u == null) throw new IllegalArgumentException("no folder");
        return Uri.parse(u);
    }

    private static String clean(String path) {
        if (path == null) return "";
        String p = path;
        while (p.startsWith("/")) p = p.substring(1);
        while (p.endsWith("/")) p = p.substring(0, p.length() - 1);
        if (p.contains("..")) throw new IllegalArgumentException("bad path");
        return p;
    }

    private static String docId(Uri tree, String path) {
        String root = DocumentsContract.getTreeDocumentId(tree);
        String p = clean(path);
        if (p.isEmpty()) return root;
        return root.endsWith(":") ? root + p : root + "/" + p;
    }

    private static Uri doc(Uri tree, String path) {
        return DocumentsContract.buildDocumentUriUsingTree(tree, docId(tree, path));
    }

    private static String parentOf(String path) {
        String p = clean(path);
        int i = p.lastIndexOf('/');
        return i < 0 ? "" : p.substring(0, i);
    }

    private static String nameOf(String path) {
        String p = clean(path);
        int i = p.lastIndexOf('/');
        return i < 0 ? p : p.substring(i + 1);
    }

    private ContentResolver cr() {
        return getContext().getContentResolver();
    }

    /** {dir, size} or null if there's nothing at that path. */
    private JSObject statOf(Uri tree, String path) {
        String[] cols = { Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE };
        try (Cursor c = cr().query(doc(tree, path), cols, null, null, null)) {
            if (c == null || !c.moveToFirst()) return null;
            JSObject o = new JSObject();
            o.put("dir", Document.MIME_TYPE_DIR.equals(c.getString(0)));
            o.put("size", c.isNull(1) ? 0 : c.getLong(1));
            return o;
        } catch (Exception e) {
            return null; // the provider throws for a missing file
        }
    }

    private Uri createFile(Uri tree, String path) throws Exception {
        Uri parent = doc(tree, parentOf(path));
        Uri made = DocumentsContract.createDocument(cr(), parent, BINARY, nameOf(path));
        if (made == null) throw new Exception("couldn't create " + path);
        return made;
    }

    private void fail(PluginCall call, Exception e) {
        call.reject(e.getClass().getSimpleName() + ": " + e.getMessage());
    }

    // -------------------------------------------------------------- operations ---
    @PluginMethod
    public void stat(PluginCall call) {
        try {
            JSObject s = statOf(tree(call), call.getString("path", ""));
            JSObject r = new JSObject();
            r.put("exists", s != null);
            if (s != null) {
                r.put("dir", s.getBool("dir"));
                r.put("size", s.getLong("size"));
            }
            call.resolve(r);
        } catch (Exception e) {
            fail(call, e);
        }
    }

    @PluginMethod
    public void list(PluginCall call) {
        try {
            Uri tree = tree(call);
            Uri kids = DocumentsContract.buildChildDocumentsUriUsingTree(tree, docId(tree, call.getString("path", "")));
            String[] cols = { Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE };
            JSArray out = new JSArray();
            try (Cursor c = cr().query(kids, cols, null, null, null)) {
                while (c != null && c.moveToNext()) {
                    JSObject o = new JSObject();
                    o.put("name", c.getString(0));
                    o.put("dir", Document.MIME_TYPE_DIR.equals(c.getString(1)));
                    o.put("size", c.isNull(2) ? 0 : c.getLong(2));
                    out.put(o);
                }
            }
            JSObject r = new JSObject();
            r.put("entries", out);
            call.resolve(r);
        } catch (Exception e) {
            fail(call, e);
        }
    }

    @PluginMethod
    public void read(PluginCall call) {
        try {
            long offset = call.getLong("offset", 0L);
            long length = call.getLong("length", -1L);
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            try (InputStream in = cr().openInputStream(doc(tree(call), call.getString("path", "")))) {
                if (in == null) throw new Exception("can't open");
                long skipped = 0;
                while (skipped < offset) {
                    long n = in.skip(offset - skipped);
                    if (n <= 0) break;
                    skipped += n;
                }
                byte[] chunk = new byte[1 << 16];
                long left = length < 0 ? Long.MAX_VALUE : length;
                while (left > 0) {
                    int n = in.read(chunk, 0, (int) Math.min(chunk.length, left));
                    if (n < 0) break;
                    buf.write(chunk, 0, n);
                    left -= n;
                }
            }
            JSObject r = new JSObject();
            r.put("data", Base64.encodeToString(buf.toByteArray(), Base64.NO_WRAP));
            call.resolve(r);
        } catch (Exception e) {
            fail(call, e);
        }
    }

    private void put(PluginCall call, boolean append) {
        try {
            Uri tree = tree(call);
            String path = call.getString("path", "");
            byte[] data = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
            Uri target = statOf(tree, path) != null ? doc(tree, path) : createFile(tree, path);
            try (OutputStream out = cr().openOutputStream(target, append ? "wa" : "wt")) {
                if (out == null) throw new Exception("can't write");
                out.write(data);
                out.flush();
            }
            call.resolve();
        } catch (Exception e) {
            fail(call, e);
        }
    }

    @PluginMethod
    public void write(PluginCall call) {
        put(call, false);
    }

    @PluginMethod
    public void append(PluginCall call) {
        put(call, true);
    }

    @PluginMethod
    public void mkdirs(PluginCall call) {
        try {
            Uri tree = tree(call);
            String p = clean(call.getString("path", ""));
            if (!p.isEmpty()) {
                String sofar = "";
                for (String seg : p.split("/")) {
                    String next = sofar.isEmpty() ? seg : sofar + "/" + seg;
                    JSObject s = statOf(tree, next);
                    if (s == null) {
                        if (DocumentsContract.createDocument(cr(), doc(tree, sofar), Document.MIME_TYPE_DIR, seg) == null)
                            throw new Exception("couldn't make folder " + next);
                    } else if (!s.getBool("dir")) {
                        throw new Exception(next + " is a file");
                    }
                    sofar = next;
                }
            }
            call.resolve();
        } catch (Exception e) {
            fail(call, e);
        }
    }

    @PluginMethod
    public void remove(PluginCall call) {
        try {
            Uri tree = tree(call);
            String path = call.getString("path", "");
            if (statOf(tree, path) != null) DocumentsContract.deleteDocument(cr(), doc(tree, path));
            call.resolve();
        } catch (Exception e) {
            fail(call, e);
        }
    }

    /** Move `from` over `to` in the same folder (a finished temp file into place). */
    @PluginMethod
    public void replace(PluginCall call) {
        try {
            Uri tree = tree(call);
            String from = call.getString("from", "");
            String to = call.getString("to", "");
            if (!parentOf(from).equals(parentOf(to))) throw new IllegalArgumentException("not the same folder");
            if (statOf(tree, to) != null) DocumentsContract.deleteDocument(cr(), doc(tree, to));
            if (DocumentsContract.renameDocument(cr(), doc(tree, from), nameOf(to)) == null)
                throw new Exception("couldn't rename " + from);
            call.resolve();
        } catch (Exception e) {
            fail(call, e);
        }
    }
}
