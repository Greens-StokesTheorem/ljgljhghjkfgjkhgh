import express from "express";
import cors from "cors";
import entitiesRouter from "./routes/entities.js";
import categoriesRouter from "./routes/categories.js";
import columnsRouter from "./routes/columns.js";

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors());
app.use(express.json());

app.get("/api/health", (_req, res) => {
	res.json({ status: "ok" });
});

app.use("/api/entities", entitiesRouter);
app.use("/api/categories", categoriesRouter);
app.use("/api/columns", columnsRouter);

app.listen(PORT, () => {
	console.log(`SyncedSpace backend running on http://localhost:${PORT}`);
});
