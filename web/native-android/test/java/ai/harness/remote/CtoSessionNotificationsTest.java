package ai.harness.remote;

import org.junit.Test;

import static ai.harness.remote.CtoSessionNotifications.Source.APPROVALS;
import static ai.harness.remote.CtoSessionNotifications.Source.CTO;
import static ai.harness.remote.CtoSessionNotifications.Source.ORDINARY;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class CtoSessionNotificationsTest {
    @Test public void theLaneWinsOverTheSessionTitleAndOwnerTakeover() {
        for (int port : new int[] {5903, 5904}) {
            CtoSessionNotifications.Source source = CtoSessionNotifications.source("http://100.113.127.95:" + port, null, "renamed", "saved");
            assertEquals(CTO, source);
            assertTrue(CtoSessionNotifications.mute(false, source, "abc-123", "Owner renamed this", null, null));
            assertFalse(CtoSessionNotifications.mute(true, source, "abc-123", "Owner renamed this", null, null));
        }
    }

    @Test public void approvalsAreExemptAndTimedIsAnOrdinaryConnection() {
        assertEquals(APPROVALS, CtoSessionNotifications.source("http://ax42:5905", null, null, "fleet"));
        assertFalse(CtoSessionNotifications.mute(false, APPROVALS, "job-123", "CTO · SSH admin", null, null));
        assertEquals(ORDINARY, CtoSessionNotifications.source("http://ax42:5906", null, "server-timed", "saved"));
        assertFalse(CtoSessionNotifications.mute(false, ORDINARY, "abc-123", "Review CTO notes", null, null));
    }

    @Test public void originationEvidenceCanBeIndependentOfConnection() {
        assertTrue(CtoSessionNotifications.mute(false, ORDINARY, "job-abcdef", null, null, null));
        assertTrue(CtoSessionNotifications.mute(false, ORDINARY, "abc-123", "ACP CTO · implement · Test", null, null));
        assertTrue(CtoSessionNotifications.mute(false, ORDINARY, "abc-123", null, " CTO ", null));
        assertTrue(CtoSessionNotifications.mute(false, ORDINARY, "abc-123", null, null, "/home/opsbot/work/job-aaa"));
    }
}
