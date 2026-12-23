package app.voicegarden.mobile;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(PoolFolderPlugin.class); // the sync folder (see PoolFolderPlugin)
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
