package showcase.pdg;

public class LedgerService {
    public String inspectAccount(Object req, Object stmt, boolean auditMode) {
        String acct = req.getParameter("acct");
        if (auditMode) {
            return stmt.executeQuery("SELECT * FROM ledger WHERE acct = '" + acct + "'");
        }
        return "skipped";
    }
}
